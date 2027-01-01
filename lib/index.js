import { parseCpus, runnerCpus } from './cpu.js'

/**
 * dsh-cnb Host half.
 *
 * One CNB capability surface shared by three callers:
 *  - the Web panel (through `webServer` routes under `/dsh-cnb/`),
 *  - the agent (through the `cnb_*` tools),
 *  - the model gateway automation (through `configEditor`, so the CNB AI proxy
 *    lands in `llm-pi-ai` as a real provider route).
 *
 * The CNB access token is a credential record rather than configuration: it is
 * minted by a QR sign-in, rotates independently of the profile, and must never
 * appear in a patch file.
 */
import { createOpenRung, sampleCountries } from './openrung.js'
import { vpnCommands, vpnTrial } from './vpn-scripts.js'
import { buildVpnChange, inspectVpn, planVpn, readVpnSource } from './vpn-cloud.js'
import { randomBytes, randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { dirname as dirnamePath, join as joinPath } from 'node:path'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { CnbApi, CnbError, DEFAULT_LOGIN_DAYS, GATEWAY_BASE_PATH, LoginAttempt, extractMissingScopes, message } from './cnb-client.js'
import { consoleGrantHint, essentialScopes, fetchScopeTable, fullScopes, pluginScopes } from './scopes.js'
import { parseMiniYaml, readWorkspaceConfig } from './mini-yaml.js'
import { qrSvgPath } from './qr.js'
import {
  accountIdFor,
  accountKeySegment,
  activate as vaultActivate,
  describeVault,
  emptyIndex,
  healthOf,
  indexFrom,
  isAccountId,
  removeAccount as vaultRemove,
  relabel as vaultRelabel,
  touch as vaultTouch,
  upsertAccount,
} from './accounts.js'
import {
  DEFAULT_CANDIDATES,
  DEFAULT_CLOUD_PORT,
  MARKERS,
  PROVISION_STEPS,
  cloudProviderProfile,
  DEFAULT_GATEWAY_CPUS,
  defaultRepoName,
  keyRefForOrg,
  normalizeProviderRoute,
  routeForOrg,
  markersComplete,
  mintGatewayKey,
  parseGatewayMarkers,
  scaffoldCommitConfig,
  scaffoldCnbYml,
  splitModels,
  wrapInlineStage,
} from './provision.js'
import { buildScaffold } from './scaffold.js'
import {
  CLEANUP_MAX_PER_RUN,
  cleanupDaemonScript,
  DEFAULT_CLEANUP_SETTINGS,
  describeAge,
  isGatewayRepository,
  matchesFilter,
  normalizeCleanupSettings,
  planWorkspaceCleanup,
  planRepositoryCleanup,
  repoNameOf,
  summarizeBulkDelete,
  Semaphore,
} from './cleanup.js'
import { highestEffort, MODEL_CATALOG, MODEL_CHOICES, canonicalModelId, describeModel, isImportableModel, defaultReasoning, reasoningEffortMap } from './model-catalog.js'
import {
  applyStatus as applyNpcStatus,
  computePercent as computeNpcPercent,
  createNpcTaskStore,
  describeNpcStage,
  NPC_PARSER_VERSION,
  normalizeTaskStatus,
  parseNpcStageLog,
  stripNpcLogLines,
  tailOutput,
  taskView,
} from './npc-tasks.js'
import {
  buildImportedModelProfile,
  buildImportedModelProfiles,
  buildImportedModels,
  readModelImportSettings,
} from './model-import.js'
import { localGatewayAvailability, localUpstreamUrl } from './local-gateway.js'
import { heartbeatConfig, inspectAll, inspectWorkspace } from './keepalive.js'
import { autoKeepaliveConfig, planAction } from './autokeep.js'
import { HOT_NPCS } from './hot-npcs.js'
import { createAssistant } from './assistant.js'

/** 内置清单里「CodeBuddy 系」主条目（NPC 仓库已更名为 npc/WorkBuddyCode，npc/CodeBuddy 作为别名保留）。 */
const NPC_PRIMARY_SLUG = 'npc/WorkBuddyCode'

/** 某条内置 NPC 的主条目（同时认 slug 与 aliases）。 */
function findHotNpc(slug) {
  return HOT_NPCS.find((entry) => entry.slug === slug || (entry.aliases ?? []).includes(slug))
}
import { planRestart } from './immortal.js'
import { createWorkspaceGuard } from './workspace-guard.js'
import { describeSessionAdoption, surveySessionSelections } from './session-adopt.js'
import { classifyGatewayError } from './model-guard.js'
import {
  buildDeployCnbYml,
  MARKET_CPUS_DEFAULT,
  MARKET_CPUS_MAX,
  MARKET_CPUS_MIN,
  MARKET_CPUS_PRESETS,
  findTemplate,
  imageKind,
  marketCpusChoices,
  normalizeMarketCpus,
  parseDeployMarkers,
  deploymentVerdict,
  writeCatalog,
  planDeployment,
  repoNameFor,
  searchTemplates,
  templateTags,
} from './market.js'

import {
  DSH_DEFAULT_EFFORT,
  DSH_DEFAULT_MODEL,
  DSH_GATEWAY_PORT,
  DSH_MODELS,
  DSH_TEMPLATE_CODE,
  DSH_TEMPLATE_NAME,
  DSH_WEB_PORT,
  buildDshCnbYml,
  dshMeta,
  dshReadme,
} from './dsh-template.js'
import { gatewayImage } from './market-gateway.js'
import { classifyFailure, repairPrompt, repairText, REPAIR_NPC } from './market-repair.js'
import { checkPreview, previewCandidates, previewHistory } from './market-preview.js'
import { formatCredentialBlock, adminProfileSummary } from './market-admin.js'

export const name = 'dsh-cnb'

/** Credential record holding the CNB access token and the account it belongs to. */
const CREDENTIAL_SCOPE = 'dsh-cnb'
const CREDENTIAL_ID = 'cnb-token'

/**
 * The address the *active* sign-in lives at.
 *
 * It keeps its old name on purpose: every path in this file — the API client, the
 * gateway, the doctor, the ambient fallback — reads one record, and nothing has to
 * learn a new address for multiple accounts to work. Switching writes a different
 * payload here.
 */
const RECORD_KEY = `${CREDENTIAL_SCOPE}/${CREDENTIAL_ID}`

/**
 * The account vault's index: names, timestamps, and health — never a token.
 *
 * One record per account holds the payload (`dsh-cnb/account-<id>`); this one holds
 * what the panel lists. Splitting them is what makes it safe to hand the list to the
 * browser: a name and a boolean cannot be replayed as a credential.
 */
const ACCOUNT_INDEX_KEY = `${CREDENTIAL_SCOPE}/accounts`

/** Charge resource types the usage view exposes, in display order. */
const USAGE_TYPES = [
  ['charge_type_git', 'Git 存储'],
  ['charge_type_object', '对象存储'],
  ['charge_type_ci', '云原生构建'],
  ['charge_type_dev', '云原生开发'],
  ['charge_type_ci_gpu', '构建 GPU'],
  ['charge_type_dev_gpu', '开发 GPU'],
  ['charge_type_credit', 'AI Credits'],
]

/** The console's pipeline ordinal at the end of a full environment id, e.g. `-001`. */
const PIPELINE_SUFFIX = /-\d{3}$/

/** How desktop editors attach, which is one mechanism rather than per-editor URLs. */
const CLIENT_HINT =
  'VS Code / Cursor / Windsurf / Zed / CodeBuddy 通过 Remote-SSH 连接：镜像需预装 openssh-server，' +
  '客户端装 Remote-SSH 插件后填上面的连接串。JetBrains 走 Gateway（同样 SSH），IDE 需装在 /ide_cnb。'

/** Ports offered as ready-made preview links; the template accepts any. */
const DEFAULT_PREVIEW_PORTS = [3000, 5173, 8080, 8000, 5000]

/** Targets the permission probe aims at: they cannot exist, so nothing happens. */
const DOCTOR_PROBE_SN = 'cnb-dsh-probe-000000'
const DOCTOR_PROBE_REPO = 'dsh-probe/does-not-exist'

/** Default provider route name written into `llm-pi-ai`. */
const DEFAULT_PROVIDER_ROUTE = 'cnb-gateway'

/**
 * Credential reference the gateway provider reads its key from.
 *
 * It is deliberately not `CNB_TOKEN`: that name holds whatever the panel signed in
 * with, and the AI gateway accepts only a pipeline token — a personal one is refused
 * with "[NO_RIGHT] OpenAPI only allowed in pipeline". Sharing one name means whichever
 * was written last decides, so the gateway breaks the moment someone scans in.
 */
const GATEWAY_KEY_REF = 'CNB_GATEWAY_TOKEN'

/** Where the gateway's own pipeline token is kept when one has been imported. */
const GATEWAY_CREDENTIAL = `${CREDENTIAL_SCOPE}/gateway-token`

/**
 * 云网关的访问 key 存在哪。
 *
 * 它和 `CNB_GATEWAY_TOKEN` 是两件事：后者是**上游**流水线令牌（只在云环境里有），
 * 前者是**下游**客户端出示给云网关代理的 key。混成一个名字会让「换环境」变成
 * 「换令牌」，而这两个生命周期并不一样。
 */
const CLOUD_KEY_REF = 'DSH_CLOUD_GW_KEY'

/**
 * 写进 provider 画像的默认输入模态。
 *
 * 上游 `/-/ai-ide/v2` 的目录模型实测都能读图（2026-11：三圆图能数出个数、说出
 * 横排、认出颜色），所以这里声明 `image` 不是乐观假设，而是与实际能力一致。
 * 关掉它会让 pi-ai 在发请求前就拒绝带图消息 —— 用户看到的是一句
 * "does not support image input"，而真正的原因在画像里。
 */
const DEFAULT_MODEL_INPUT = ['text', 'image']

// 仓库探测前也显示完整目录，顺序与新建网关相同。
const FALLBACK_MODELS = DEFAULT_CANDIDATES.map(id => {
  const { label, contextWindow, maxTokens } = MODEL_CATALOG[id]
  return { id, name: label, contextWindow, maxTokens }
})

/** @param {unknown} value */
function asString(value) {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

// 显式清单里只剩已移除的模型时停止导入，避免静默改用其他计费模型。
function importModels(entries) {
  const models = entries.filter((entry) => isImportableModel(typeof entry === 'string' ? entry : entry?.id))
  if (!models.length) throw new CnbError('没有可导入的模型，请重新选择模型')
  return models
}

function gatewayCandidates(models) {
  return Array.isArray(models) && models.length ? importModels(models.map(asString)) : DEFAULT_CANDIDATES
}

/** @param {unknown} value @param {number} fallback */
function asNumber(value, fallback) {
  const number = Number(value)
  return Number.isFinite(number) ? number : fallback
}

/**
 * 网关导入（含 dsh 一键部署后写 provider）使用的模型画像，
 * 与「模型导入」/「模型接入」完全同源：同一份 MODEL_CHOICES，
 * vision -> input，能力来自 describeModel；tier 不进 provider 配置。
 * 传入 settings（已持久化）时应用 tier/vision 配置。
 */
export function gatewayImportModels(settings) {
  const normalized = settings !== null && typeof settings === 'object' ? settings : {}
  return MODEL_CHOICES.map((entry) => buildImportedModelProfile(entry.id, normalized))
}

/**
 * The provider profile this plugin writes: an OpenAI-compatible route pointed at
 * the repo's AI proxy. CNB's gateway streams only, which is exactly what the
 * adapter does, and echoes `reasoning_content` which pi-ai already reads.
 *
 * `input` is the only key pi-ai reads for modalities. Writing `input_modalities`
 * instead does not degrade gracefully: schemastery keeps the unknown key and
 * leaves `input` at its `[]` default, so the provider advertises nothing, and
 * pi-ai rejects every image with "does not support image input" before the
 * request is ever sent. Measured 2026-11 against `/-/ai-ide/v2`: every catalog
 * model except the unentitled `glm-5.3-flashx` genuinely reads images (counts
 * shapes, names colours), so declaring `text` + `image` matches reality.
 *
 * ## baseURL 必须是 v2
 *
 * pi-ai 用 OpenAI SDK，请求 URL = `baseURL + '/chat/completions'`。所以 baseURL
 * 写 `.../-/ai` 就等价于打 v1 的 `/-/ai/chat/completions`，而那个端点**忽略
 * model 字段**：实测（2026-12-13）对 deepseek-v4.1-flash / glm-5.3-flash / hy4 /
 * step-5 / minimax-m4 依次请求，五次响应的 `model` 都是 `hy4-flash`。
 *
 * 后果是「模型选择器是假的」：用户选了贵的、或者选了支持长上下文的，实际跑的
 * 还是默认那一个。它不报错、不变慢，只是静默地换成另一个模型 —— 这类问题只能
 * 靠核对响应里的 model 字段发现。写成 v2 之后 model 与请求一一对应。
 *
 * @param {{ repo: string, model: string, models: Array<{ id: string, contextWindow?: number, maxTokens?: number, input?: string[] }> }} input
 */
export function gatewayProviderProfile(input) {
  return {
    displayName: `CNB 网关 (${input.repo})`,
    api: 'openai-completions',
    baseURL: `https://api.cnb.cool/${input.repo}${GATEWAY_BASE_PATH}`,
    apiKeyEnv: GATEWAY_KEY_REF,
    ...defaultReasoning(input.models.map(model => model.id)),
    models: input.models.map((model) => {
      const known = MODEL_CATALOG[canonicalModelId(model.id)]
      const efforts = Array.isArray(model.efforts) && model.efforts.length > 0
        ? model.efforts
        : known?.efforts ?? ['high']
      const reasoningEfforts = reasoningEffortMap(model.id, efforts)
      return {
        id: model.id,
        name: model.name ?? model.id,
        contextWindow: model.contextWindow ?? known?.contextWindow ?? 1_000_000,
        maxTokens: model.maxTokens ?? known?.maxTokens ?? 128_000,
        input: Array.isArray(model.input) && model.input.length > 0 ? [...model.input] : DEFAULT_MODEL_INPUT,
        reasoningEfforts,
        compat: { supportsUsageInStreaming: true, supportsReasoningEffort: Boolean(known) || efforts.length > 1 },
      }
    }),
    compat: { supportsUsageInStreaming: true, supportsReasoningEffort: true, maxTokensField: 'max_tokens' },
  }
}

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {{ webOrigin?: string, apiOrigin?: string, requestTimeoutMs?: number }} [config]
 */
export function apply(ctx, config = {}) {
  const webOrigin = asString(config.webOrigin) ?? 'https://cnb.cool'
  const apiOrigin = asString(config.apiOrigin) ?? 'https://api.cnb.cool'
  const requestTimeoutMs = asNumber(config.requestTimeoutMs, 25_000)

  /** The live QR attempt; only one runs at a time, matching the CNB console. */
  let attempt = null
  /** Cached identity of the signed-in account, invalidated when the token moves. */
  let identity = null
  /** What the startup adoption attempt concluded, for the panel to display. */
  let adoptOutcome = null
  /**
   * 云网关的开通结果（最近一次）。
   *
   * 只活在内存里：地址会随环境重建而变，把它持久化等于给用户一个「看起来配好了、
   * 其实指向已死域名」的假象。provider 配置本身由 configEditor 落盘，那才是事实来源。
   */
  let cloudState = {}
  /**
   * 清理相关的运行期状态：定时器、上次批量删除、上次自动清理的结果。
   *
   * 只活在内存里（和 `cloudState` 同一个理由：这些是「刚发生了什么」，
   * 不是配置）。设置本身持久化在 `readCleanupSettings` 那一层。
   */
  const cleanupState = { timer: null, lastBulk: null, lastRun: null }
  /** The last vault failure, kept so `status()` can say why the list is empty. */
  let vaultIssue = null
  /**
   * NPC 任务存储（`$DSH_HOME/dsh-cnb/npc-tasks.json`）。用 `harnessHome()` 延迟解析，
   * 这样桌面端/测试里 DSH_HOME 变化后仍指向同一位置。
   */
  const npcTaskStore = createNpcTaskStore({ home: harnessHome() })
  const assistant = createAssistant({
    home: harnessHome(), web: webOrigin, owner: currentAccountId, context: accountContext,
    tasks: npcTaskStore, dispatch: npcDispatchOp, progress: refreshNpcTaskRecord, cancel: npcCancelOp,
    open: openEnvironment, stop: closeEnvironment, write: writeFilesThroughBuild, waitForBuild,
  })

  async function accountContext() {
    const record = await readRecord()
    const owner = accountIdOfRecord(record)
    if (!owner) throw new CnbError('请先登录 CNB')
    const cnb = new CnbApi({
      token: () => record?.token ?? process.env.CNB_TOKEN,
      session: () => record?.session,
      api: apiOrigin,
      web: webOrigin,
      timeoutMs: requestTimeoutMs,
    })
    return { owner, api: cnb }
  }


  // ---------------------------------------------------------------- credentials

  // Early DSH versions store only named secrets. Keep grant payloads in the
  // same protected store and encode record keys as unique POSIX identifiers.
  function withRecords(provider) {
    if (!provider || typeof provider.readRecord === 'function' || typeof provider.resolve !== 'function') return provider
    const ref = (key) => 'DSH_CNB_RECORD_' + Buffer.from(key).toString('hex').toUpperCase()
    async function readRecord(key) {
      const entry = await provider.resolve(ref(key))
      if (!entry?.value) return undefined
      try {
        return JSON.parse(entry.value)
      } catch {
        throw new CnbError('CNB 凭据记录格式错误，请重新登录')
      }
    }
    return {
      resolve: provider.resolve.bind(provider),
      set: provider.set?.bind(provider),
      readRecord,
      async modifyRecord(key, change) {
        const previous = await readRecord(key)
        const next = await change(previous)
        if (next === undefined) return previous
        await provider.set(ref(key), JSON.stringify(next))
        return next
      },
      deleteRecord: async (key) => provider.unset(ref(key)),
    }
  }

  /**
   * The active credential record's raw payload.
   *
   * A session-only record is legitimate: the scan succeeded and the browser session
   * works even when no minted bearer passed verification. It has no token, so anything
   * that needs one must check.
   * @returns {Promise<Record<string, any> | undefined>}
   */
  async function readActivePayload() {
    const credentials = withRecords(ctx.get('credentials'))
    if (!credentials) return undefined
    const record = await credentials.readRecord(RECORD_KEY)
    if (!record || record.kind !== 'grant') return undefined
    const payload = record.payload
    if (!payload || typeof payload !== 'object') return undefined
    const token = typeof payload.token === 'string' ? payload.token : ''
    const session = typeof payload.session === 'string' ? payload.session : undefined
    if (token === '' && session === undefined) return undefined
    return payload
  }

  /** @param {Record<string, any>} payload */
  function normalizePayload(payload) {
    return {
      token: typeof payload.token === 'string' ? payload.token : '',
      user: payload.user,
      description: payload.description,
      expiredAt: payload.expiredAt,
      loginAt: payload.loginAt,
      scope: payload.scope,
      scopeProfile: payload.scopeProfile,
      // The web session captured at sign-in. Keeping it here is what allows a
      // later token problem to be repaired without asking for another scan, and it is
      // the only credential a session-only record has.
      session: typeof payload.session === 'string' ? payload.session : undefined,
      sessionSavedAt: payload.sessionSavedAt,
      tokenName: typeof payload.tokenName === 'string' ? payload.tokenName : undefined,
      sessionExpiresAt: typeof payload.sessionExpiresAt === 'string' ? payload.sessionExpiresAt : undefined,
      sessionMaxAgeSeconds: typeof payload.sessionMaxAgeSeconds === 'number' ? payload.sessionMaxAgeSeconds : undefined,
      cookieName: typeof payload.cookieName === 'string' ? payload.cookieName : undefined,
      accountId: isAccountId(payload.accountId) ? payload.accountId : undefined,
    }
  }

  /** @returns {Promise<ReturnType<typeof normalizePayload> | undefined>} */
  async function readRecord() {
    const payload = await readActivePayload()
    return payload === undefined ? undefined : normalizePayload(payload)
  }

  // --------------------------------------------------------------------- vault

  /** @param {string} id */
  function accountPayloadKey(id) {
    return `${CREDENTIAL_SCOPE}/${accountKeySegment(id)}`
  }

  /**
   * The vault index, adopting a pre-vault sign-in the first time it is needed.
   *
   * Before multiple accounts existed the plugin kept exactly one record. An install
   * upgrading into this build has a live token and no index, and it must show up in the
   * list instead of appearing to have been lost — so an index that cannot name its
   * active account adopts whatever the active record holds.
   *
   * A vault write failure never breaks `status()`: the panel degrades to the single
   * account it can still read, and the reason is reported rather than swallowed.
   * @returns {Promise<ReturnType<typeof emptyIndex>>}
   */
  async function readIndex() {
    const credentials = withRecords(ctx.get('credentials'))
    if (!credentials) return emptyIndex()
    let index = indexFrom(await credentials.readRecord(ACCOUNT_INDEX_KEY))
    if (index.accounts.length > 0 && index.activeId !== null) return index
    const active = await readActivePayload()
    if (active === undefined) return index
    try {
      const adopted = upsertAccount(index, active)
      const payload = { ...active, accountId: adopted.id }
      await credentials.modifyRecord(accountPayloadKey(adopted.id), async () => ({ kind: 'grant', payload }))
      await saveIndex({ ...adopted.index, activeId: adopted.id })
      vaultIssue = null
      return { ...adopted.index, activeId: adopted.id }
    } catch (error) {
      // The account still works; only the list cannot name it. Say so in the panel.
      vaultIssue = `账户列表写入失败：${message(error)}`
      console.warn(`[dsh-cnb] ${vaultIssue}`)
      return index
    }
  }

  /** @param {ReturnType<typeof emptyIndex>} index */
  async function saveIndex(index) {
    const credentials = withRecords(ctx.get('credentials'))
    if (!credentials) throw new CnbError('当前 profile 没有 credentials 服务，无法保存 CNB 账户列表')
    // An empty vault is an absent record, not an empty one: leaving `accounts: []`
    // behind would make a signed-out install look like it had state to explain.
    if (index.accounts.length === 0) {
      await credentials.deleteRecord(ACCOUNT_INDEX_KEY)
      return
    }
    await credentials.modifyRecord(ACCOUNT_INDEX_KEY, async () => ({ kind: 'grant', payload: index }))
  }

  /** @param {string} id @returns {Promise<Record<string, any> | undefined>} */
  async function readAccountPayload(id) {
    const credentials = withRecords(ctx.get('credentials'))
    if (!credentials) return undefined
    const record = await credentials.readRecord(accountPayloadKey(id))
    if (!record || record.kind !== 'grant') return undefined
    const payload = record.payload
    if (!payload || typeof payload !== 'object') return undefined
    return payload
  }

  /**
   * Make one stored payload the live credential.
   *
   * Everything else in this file reads `dsh-cnb/cnb-token`, so a switch is a copy into
   * that address plus a pointer move — no caller has to know accounts exist.
   * @param {Record<string, any>} payload
   */
  async function installActive(payload) {
    const credentials = await credentialsService()
    await credentials.modifyRecord(RECORD_KEY, async () => ({ kind: 'grant', payload }))
    identity = null
    api = null
  }

  /**
   * Persist (or clear) the active sign-in and keep the vault in step.
   *
   * The active record stays authoritative — it is what the API client, the gateway and
   * the doctor read — while the vault keeps one payload per account so a different
   * sign-in no longer overwrites the previous one. Whatever was just written is what is
   * active, because a person who scanned (or pasted) an account means to use it.
   * @param {Record<string, unknown> | undefined} payload
   * @returns {Promise<{ id: string | null, created: boolean, replaced: string | null }>}
   */
  async function writeRecord(payload, options = {}) {
    /**
     * `options.keepActive` 把「添加账号」和「用这个账号」分开。
     *
     * 往常写记录等于「现在起用这个账号」，扫码的人当然这个意思。但面板上的
     * 「添加账户」是往列表里再塞一个：把新账号设为当前，会让用户正在看的仓库、
     * 环境瞬间换成别人的，看起来像数据丢了。所以这个可选开关只把新账号写进
     * 列表，当前账号仍指向原来那条；面板随后用 accounts.switch 决定要不要换。
     */
    // 等它就绪，而不是同步取一次就判定「没有」——桌面端首次启动常常慢一步。
    const credentials = await credentialsService()
    if (payload === undefined) {
      // `modifyRecord` returning `undefined` means "leave the record as it is" — it is
      // not a delete. Clearing a sign-in therefore has to use `deleteRecord`, or the
      // account survives a logout while the panel reports success.
      const cleared = await signOut()
      return { id: null, created: false, replaced: cleared.removed }
    }
    const index = await readIndex()
    const previousActive = index.activeId
    const stored = upsertAccount(index, payload)
    const withId = { ...payload, accountId: stored.id }
    await credentials.modifyRecord(accountPayloadKey(stored.id), async () => ({ kind: 'grant', payload: withId }))
    if (options.keepActive === true && previousActive !== null && previousActive !== stored.id) {
      // 只入列表，不动当前账号：切换留给面板明确决定。
      await saveIndex(stored.index)
      return {
        id: stored.id,
        created: stored.created,
        replaced: null,
        keptActive: previousActive,
      }
    }
    await saveIndex({ ...stored.index, activeId: stored.id })
    await credentials.modifyRecord(RECORD_KEY, async () => ({ kind: 'grant', payload: withId }))
    identity = null
    api = null
    return {
      id: stored.id,
      created: stored.created,
      // The account that was current before this write. When it differs from `id`,
      // the sign-in just switched accounts rather than refreshing the same one — worth
      // telling the panel, because the other account is still stored, not replaced.
      replaced: previousActive !== null && previousActive !== stored.id ? previousActive : null,
      keptActive: null,
    }
  }

  /**
   * Sign out of the current account and delete its credential.
   *
   * Signing out is the one action whose whole promise is that the credential stops
   * existing: `modifyRecord(key, () => undefined)` is not a delete (the seam reads that
   * as "leave it alone"), so this path uses `deleteRecord` for both the active record and
   * the vault's copy of that account. The other accounts are untouched — they were never
   * signed into this session — and the pointer goes to nobody, because signing out means
   * "not using an account right now", not "use the other one instead". Picking another
   * one up is `accounts.switch`, one click away.
   * @returns {Promise<{ removed: string | null, kept: number }>}
   */
  async function signOut() {
    const credentials = await credentialsService()
    const index = await readIndex()
    const activeId = index.activeId
    let next = index
    if (activeId !== null) {
      await credentials.deleteRecord(accountPayloadKey(activeId))
      next = { ...vaultRemove(index, activeId), activeId: null }
    }
    await saveIndex(next)
    // The active record is the credential every caller reads; it goes last so a
    // half-finished sign-out can never leave the panel signed in over an empty vault.
    await credentials.deleteRecord(RECORD_KEY)
    identity = null
    api = null
    return { removed: activeId, kept: next.accounts.length }
  }

  // ------------------------------------------------------------------ accounts

  /** The vault as the panel and the agent see it — names and health, never a secret. */
  async function listAccounts() {
    const index = await readIndex()
    const vault = describeVault(index)
    const active = index.accounts.find((entry) => entry.id === index.activeId)
    return {
      ...vault,
      // The vault's own view of the active account is metadata; `status` has the
      // verified one. Saying which is which keeps the panel from over-claiming.
      active: active === undefined
        ? null
        : {
            id: active.id,
            label: active.label,
            username: active.username,
            health: vault.accounts.find((row) => row.id === active.id)?.health ?? null,
          },
      issue: vaultIssue,
      note: '账户保存在本机凭证库；切换只改变面板与网关读取的那一条记录，不会重新扫码。',
    }
  }

  /**
   * Make a stored account current.
   *
   * A switch never needs a phone: the payload is already on disk. An account whose
   * token has lapsed is repaired from its own stored session before the panel reads it,
   * so "switch to the other account" normally lands on something that answers.
   * @param {{ id?: string }} input
   */
  async function switchAccount(input = {}) {
    const id = asString(input.id)
    if (!isAccountId(id)) throw new CnbError('账户 id 无效')
    const index = await readIndex()
    const entry = index.accounts.find((row) => row.id === id)
    if (entry === undefined) throw new CnbError(`账户列表里没有 ${id}`)
    if (index.activeId === id) {
      return { switched: false, alreadyActive: true, id, vault: describeVault(index) }
    }
    const payload = await readAccountPayload(id)
    if (payload === undefined) {
      // The index outlived its payload — a hand-deleted record, or a store reset.
      await saveIndex(vaultRemove(index, id))
      throw new CnbError('这个账户的凭证记录已经不在了，已从列表移除；要恢复它需要重新扫码登录')
    }
    await installActive(payload)
    const next = vaultActivate(vaultTouch(index, id), id)
    await saveIndex(next)
    // Health here is metadata, not a live probe; a lapsed token is worth repairing
    // before the switch is reported as done, because the switch was the point.
    let healed = null
    if (healthOf(entry) !== 'ok') {
      healed = await remintToken({ reason: 'account-switch' }).catch((error) => ({ ok: false, reason: message(error) }))
    }
    return {
      switched: true,
      id,
      label: entry.label,
      healed,
      status: await status(),
    }
  }

  /**
   * Rename one stored account; an empty label restores the derived name.
   * @param {{ id?: string, label?: string }} input
   */
  async function renameAccount(input = {}) {
    const id = asString(input.id)
    if (!isAccountId(id)) throw new CnbError('账户 id 无效')
    const index = await readIndex()
    const result = vaultRelabel(index, id, asString(input.label))
    if (!result.ok) throw new CnbError(`账户列表里没有 ${id}`)
    await saveIndex(result.index)
    return describeVault(result.index)
  }

  /**
   * Remove one stored account, whichever it is.
   *
   * Removing the active one moves the pointer to the most recently used survivor and
   * installs it, so the panel never shows "signed out" while a usable account is on
   * disk. Removing the last one is exactly the single-account logout.
   * @param {{ id?: string }} input
   */
  async function removeAccount(input = {}) {
    const id = asString(input.id)
    if (!isAccountId(id)) throw new CnbError('账户 id 无效')
    const credentials = await credentialsService()
    const index = await readIndex()
    const entry = index.accounts.find((row) => row.id === id)
    if (entry === undefined) throw new CnbError(`账户列表里没有 ${id}`)
    const wasActive = index.activeId === id
    await credentials.deleteRecord(accountPayloadKey(id))

    let remaining = vaultRemove(index, id)
    // A pointer is only worth following to a payload that still exists.
    while (wasActive && remaining.activeId !== null) {
      const replacement = await readAccountPayload(remaining.activeId)
      if (replacement !== undefined) {
        await installActive(replacement)
        break
      }
      const stale = remaining.activeId
      remaining = vaultRemove(remaining, stale)
      await credentials.deleteRecord(accountPayloadKey(stale))
    }

    if (remaining.accounts.length === 0) {
      await saveIndex(remaining)
      await credentials.deleteRecord(RECORD_KEY)
      identity = null
      api = null
      return { removed: id, label: entry.label, activeId: null, switchedTo: null, vault: describeVault(emptyIndex()) }
    }

    await saveIndex(remaining)
    return {
      removed: id,
      label: entry.label,
      activeId: remaining.activeId,
      switchedTo: wasActive ? remaining.activeId : null,
      vault: describeVault(remaining),
    }
  }

  /**
   * 删掉同一身份的多余记录，只留最该留的那条。
   *
   * 同一身份的多条记录是真实会发生的：先粘贴令牌、又扫码一次；或者令牌页换了
   * 名字重导；早先版本按 token 描述当身份也算过。身份相同意味着「这是同一个人」，
   * 留多条只会让切换结果不可预测 —— 而且其中一条可能是过期令牌，选中它就像
   * 切到了个死人。
   *
   * 保留规则按优先级，选中的那条留下，其余同身份的删掉：
   *  1. 当前正在用的那条（绝不能因为清理把用户踢下线）
   *  2. 健康的那条（ok > session-only > expired）
   *  3. 最近使用的那条
   * 匿名账户（`anon:` 开头）永不合并 —— 那是「谁都不知道是谁」，合起来会切错人。
   * @returns {Promise<{ removed: string[], kept: number, vault: unknown }>}
   */
  async function dedupeAccounts() {
    const credentials = await credentialsService()
    const index = await readIndex()
    const groups = new Map()
    for (const entry of index.accounts) {
      if (typeof entry.identity !== 'string' || entry.identity.startsWith('anon:')) continue
      const bucket = groups.get(entry.identity) ?? []
      bucket.push(entry)
      groups.set(entry.identity, bucket)
    }
    const rank = { ok: 0, 'session-only': 1, 'expired-session': 2, expired: 3, unknown: 4 }
    const stale = []
    for (const bucket of groups.values()) {
      if (bucket.length < 2) continue
      const ordered = [...bucket].sort((a, b) => {
        if (a.id === index.activeId) return -1
        if (b.id === index.activeId) return 1
        const health = (rank[healthOf(a)] ?? 9) - (rank[healthOf(b)] ?? 9)
        if (health !== 0) return health
        return String(b.lastUsedAt ?? '').localeCompare(String(a.lastUsedAt ?? ''))
      })
      stale.push(...ordered.slice(1).map((entry) => entry.id))
    }
    if (stale.length === 0) {
      return { removed: [], kept: index.accounts.length, vault: describeVault(index) }
    }
    let remaining = index
    for (const id of stale) {
      await credentials.deleteRecord(accountPayloadKey(id)).catch(() => {})
      remaining = vaultRemove(remaining, id)
    }
    await saveIndex(remaining)
    return {
      removed: stale,
      kept: remaining.accounts.length,
      vault: describeVault(remaining),
    }
  }

  /** @returns {Promise<string>} */
  async function currentToken() {
    const record = await readRecord()
    if (record === undefined) {
      const ambient = process.env.CNB_TOKEN
      if (typeof ambient === 'string' && ambient.trim() !== '') return ambient.trim()
      throw new CnbError('尚未登录 CNB：请先在 dsh-cnb 面板扫码登录')
    }
    return record.token
  }

  /** Lazily built OpenAPI client bound to whatever token is current. */
  let api = null
  function client() {
    api ??= new CnbApi({
      token: currentToken,
      api: apiOrigin,
      timeoutMs: requestTimeoutMs,
      web: webOrigin,
      // Lets a scope refusal retry as the signed-in person instead of failing:
      // a cookie session is not limited by the token's scopes.
      session: async () => (await readRecord())?.session,
    })
    return api
  }

  // ------------------------------------------------------------------- session

  async function status() {
    const record = await readRecord()
    let user = identity
    let probeError = null
    if (record !== undefined && user === null) {
      try {
        user = await client().me()
        identity = user
      } catch (error) {
        user = null
        probeError = message(error)
      }
    }
    // The vault is read on every status call: it is a handful of small records, and a
    // panel that lists accounts must not show a list from before the last switch.
    const vault = await listAccounts().catch((error) => {
      vaultIssue = `账户列表读取失败：${message(error)}`
      return { ...describeVault(emptyIndex()), active: null, issue: vaultIssue }
    })
    return {
      loggedIn: record !== undefined,
      user: record !== undefined ? user : null,
      account: record === undefined
        ? null
        : {
            description: record.description ?? null,
            expiredAt: record.expiredAt ?? null,
            loginAt: record.loginAt ?? null,
            tokenName: record.tokenName ?? null,
            scope: record.scope ?? null,
            accountId: record.accountId ?? null,
          },
      // A token can exist and still be powerless: CNB drops a scope whose level
      // is missing, and the resulting token answers 10023 on every call. Say so
      // explicitly instead of showing "logged in" over an empty panel.
      health: record === undefined
        ? 'signed-out'
        // A session-only record has no bearer; its calls work, but saying "ok" would
        // imply a token exists. The panel uses this to explain what it has.
        : record.scopeProfile === 'session-only'
          ? 'session-only'
        : user !== null
          ? 'ok'
          : /未登录|not logged in|HTTP 401/i.test(String(probeError))
            ? 'invalid'
            : 'no-permission',
      healthDetail: probeError,
      // Whether a future token problem can be repaired without another scan.
      sessionStored: typeof record?.session === 'string' && record.session !== '',
      sessionAge: record?.sessionSavedAt ?? null,
      // How long that session lasts, and when it lapses. The lifetime comes from the
      // record (set at sign-in); the expiry is computed from it because CNB's cookie
      // carries no readable timestamp.
      cookie: sessionLifetime(record),
      // Every stored account, active first. Names and health only — no token, no
      // session, so this is safe to render in a browser that never sees a secret.
      vault,
      pending: attempt !== null && !attempt.closed ? attempt.describe() : null,
      ambientToken: record === undefined && Boolean(process.env.CNB_TOKEN),
      // A gateway already configured by a higher layer is not a problem to fix.
      overriddenBy: overridingLayers(),
      // Why automatic adoption did or did not happen. A workspace user cannot read the
      // process log, so the answer belongs where the question is asked.
      gatewayAdoption: adoptOutcome,
      ambient: ambientPipelineToken() === null
        ? { token: false, repo: null }
        : { token: true, repo: ambientPipelineToken().repo },
      plugin: { webOrigin, apiOrigin, requestTimeoutMs },
    }
  }

  /**
   * Start (or reuse) a scan.
   *
   * No lifetime is requested: CNB decides it and announces it on the confirmation
   * response, which {@link pollLogin} records.
   */
  async function beginLogin(options = {}) {
    /**
     * `options.addOnly` 标记这次扫码是「往列表里再加一个账号」。
     *
     * 记在 attempt 上而不是随参数传一路：轮询是另一个请求，扫码的人不会每两秒
     * 重述一次意图。票被复用时要重新贴标，否则第二次点「添加账户」会继承上一张
     * 票的语义（或者反过来，把普通登录当成添加）。
     */
    const addOnly = options.addOnly === true
    const reusable = attempt !== null && !attempt.closed && Date.now() - attempt.createdAt < 240_000
    if (reusable) {
      attempt.addOnly = addOnly
      return attempt.describe()
    }
    // The lifetime is the server's decision, not a preference: CNB sets the session
    // cookie with its own Max-Age, which is read here and reported back.
    attempt = new LoginAttempt({ web: webOrigin })
    attempt.addOnly = addOnly
    await attempt.start()
    return attempt.describe()
  }

  /**
   * Poll the pending attempt; on confirmation mint a token and store it.
   * @returns {Promise<{ state: 'pending' | 'confirmed' | 'expired' | 'invalid' | 'none', detail?: unknown, login?: unknown }>}
   */
  async function pollLogin() {
    if (attempt === null || attempt.closed) return { state: 'none' }
    let result
    try {
      result = await attempt.poll()
    } catch (error) {
      // 票被 CNB 判死（errcode 3）：这一轮没有继续的价值，但**不是**用户的问题，
      // 更不能把英文原文丢到面板上让他自己判断。判死 + 回报一个可自愈的状态，
      // 由面板立刻换一张新票。
      if (error !== null && typeof error === 'object' && error.stateInvalid === true) {
        attempt.closed = true
        return { state: 'invalid', detail: { reason: message(error), hint: error.hint } }
      }
      throw error
    }
    if (result.expired) {
      attempt.closed = true
      return { state: 'expired' }
    }
    if (!result.confirmed) {
      return { state: 'pending', detail: { nickName: result.nickName, avatar: result.avatar } }
    }
    attempt.closed = true

    // Mint, then verify, then keep the best of several attempts.
    //
    // CNB answers "created" even when the scope list it was handed grants nothing,
    // and the resulting token looks identical until a call fails. So the mint is
    // not the finish line: each candidate is probed, and one that cannot even read
    // the account is reported as a failure rather than stored as a success.
    //
    // The candidates differ only in how much they ask for, from the whole platform
    // down to what this plugin itself calls. If the account's role caps a grant,
    // a narrower list can still succeed where the widest one is trimmed.
    const table = await fetchScopeTable({ web: webOrigin })
    const candidates = [
      { profile: 'full', scope: fullScopes(table) },
      { profile: 'plugin', scope: pluginScopes(table) },
      { profile: 'read-write-essential', scope: essentialScopes(table) },
    ]

    const tried = []
    for (const candidate of candidates) {
      if (candidate.scope.length === 0) continue
      let minted
      try {
        minted = await attempt.createAccessToken({ scope: candidate.scope })
      } catch (error) {
        tried.push({ profile: candidate.profile, ok: false, error: message(error) })
        continue
      }
      const verification = await verifyStoredToken(minted.token)
      const user = await new CnbApi({ token: async () => minted.token, api: apiOrigin, timeoutMs: requestTimeoutMs })
        .me()
        .catch(() => undefined)
      tried.push({
        profile: candidate.profile,
        ok: verification.ok,
        missingScopes: verification.missingScopes,
        error: verification.ok ? null : '签出的令牌缺少权限',
      })
      if (!verification.ok) continue

      const payload = {
        token: minted.token,
        tokenId: minted.tokenId ?? null,
        description: minted.description,
        tokenName: minted.description,
        expiredAt: minted.expiredAt ?? null,
        loginAt: new Date().toISOString(),
        user: user ?? { nickname: result.nickName ?? '' },
        scope: candidate.scope.join(','),
        scopeProfile: candidate.profile,
        // Keep the web session that just minted this token. It is the same
        // credential the panel used, and replaying it lets a later expiry be
        // repaired automatically instead of asking for another scan.
        session: attempt.session,
        sessionSavedAt: new Date().toISOString(),
        // The expiry the server actually set, when it sent one.
        sessionExpiresAt: attempt.sessionExpiry?.expiresAt ?? null,
        sessionMaxAgeSeconds: attempt.sessionExpiry?.maxAgeSeconds ?? null,
        cookieName: attempt.sessionExpiry?.name ?? null,
      }
      const saved = await writeRecord(payload, { keepActive: attempt.addOnly === true })
      identity = user ?? null
      return {
        state: 'confirmed',
        login: summarizeLogin(payload),
        verification,
        tried,
        // Which stored account this scan landed on, so the panel can say "已加入列表"
        // rather than implying the previous account was replaced.
        accountId: saved.id,
        created: saved.created,
        previousAccountId: saved.replaced,
        // 添加模式：当前账号仍是添加前那个，面板据此决定要不要提示切换。
        keptActive: saved.keptActive ?? null,
      }
    }

    // No minted token passed verification, but the scan itself succeeded and the
    // browser session is valid — it can read the account, and it is what every
    // scope-refused call falls back to. Throwing that away would force another scan
    // for nothing, so the session is kept and the panel is told the token is the part
    // that failed.
    const widest = candidates[0]?.scope.join(',') ?? ''
    const probeUser = await attempt.sessionUser().catch(() => undefined)
    const payload = {
      // A session-only record: no token, so nothing here claims a working bearer.
      token: '',
      description: 'dsh-cnb plugin (session only)',
      expiredAt: null,
      loginAt: new Date().toISOString(),
      user: probeUser ?? { nickname: result.nickName ?? '' },
      scope: '',
      scopeProfile: 'session-only',
      session: attempt.session,
      sessionSavedAt: new Date().toISOString(),
      sessionExpiresAt: attempt.sessionExpiry?.expiresAt ?? null,
      sessionMaxAgeSeconds: attempt.sessionExpiry?.maxAgeSeconds ?? null,
      cookieName: attempt.sessionExpiry?.name ?? null,
    }
    /**
     * 会话登录同样入列表 —— 但**只有真的拿到了会话才写**。
     *
     * 以前这里只 return，不写任何记录：扫码成功、会话有效，可面板上永远看不到
     * 这个账号，「添加账户」就表现为「扫了码但列表没多出人」。会话本身就是一份
     * 可用凭证（读操作直接走它），它属于列表。
     *
     * 反过来说，没有会话时绝不能写：一条 token 为空、session 也为空的记录，
     * 在 `readActivePayload` 眼里不是登录（它要求二者有其一），在凭证库里却是一
     * 条真实存在的记录 —— 于是「什么都没拿到」被记成了「登录过」，下一次读取
     * 还会拿它当既有账户去探身份。宁可不写，也不能写一条什么都证明不了的记录。
     */
    const hasSession = typeof attempt.session === 'string' && attempt.session !== ''
    const sessionSaved = hasSession
      ? await writeRecord(payload, { keepActive: attempt.addOnly === true })
      : { id: null, created: false, replaced: null, keptActive: null }
    const sessionUser = payload.user ?? null
    identity = sessionUser
    return {
      state: 'confirmed',
      login: summarizeLogin(payload),
      verification: { ok: false, failures: tried, missingScopes: [] },
      tried,
      scopeRequested: widest,
      sessionOnly: true,
      accountId: sessionSaved.id,
      created: sessionSaved.created,
      previousAccountId: sessionSaved.replaced,
      keptActive: sessionSaved.keptActive ?? null,
    }
  }

  /**
   * Run the doctor against a token and summarize it for the login result.
   * @param {string} token
   */
  async function verifyStoredToken(token) {
    const probe = new CnbApi({ token: async () => token, api: apiOrigin, timeoutMs: requestTimeoutMs })
    const failures = []
    for (const [name, run] of [
      ['identity', () => probe.me()],
      ['repositories', () => probe.myRepos({ pageSize: 1 })],
      ['organizations', () => probe.myGroups()],
    ]) {
      try {
        await run()
      } catch (error) {
        failures.push({ name, error: message(error), missingScopes: extractMissing(error) })
      }
    }
    return {
      ok: failures.length === 0,
      failures,
      missingScopes: [...new Set(failures.flatMap((failure) => failure.missingScopes ?? []))],
    }
  }

  /**
   * Mint a working token from a stored web session, with no user interaction.
   *
   * This is the whole point of keeping the session: once signed in, a token that
   * expires, is revoked, or turns out to lack permissions can be replaced by
   * replaying the session and asking CNB for a new one. Nothing here needs a phone.
   *
   * Every candidate scope list is tried, exactly as at sign-in, and only a token
   * that passes verification is stored.
   *
   * @param {{ reason?: string, session?: string }} [input]
   * @returns {Promise<{ ok: boolean, profile?: string, reason?: string, missingScopes?: string[] }>}
   */
  async function remintToken(input = {}) {
    const record = await readRecord()
    const session = input.session ?? record?.session
    if (typeof session !== 'string' || session === '') {
      return { ok: false, reason: '没有可用的登录会话：需要扫码一次，之后就能自动重签' }
    }
    const attemptForSession = new LoginAttempt({ web: webOrigin, session })
    const probe = await attemptForSession.probeSession()
    if (!probe.signedIn) {
      return { ok: false, reason: '登录会话已失效：需要重新扫码' }
    }

    const table = await fetchScopeTable({ web: webOrigin })
    const candidates = [
      { profile: 'full', scope: fullScopes(table) },
      { profile: 'plugin', scope: pluginScopes(table) },
      { profile: 'read-write-essential', scope: essentialScopes(table) },
    ]
    const tried = []
    for (const candidate of candidates) {
      if (candidate.scope.length === 0) continue
      let minted
      try {
        minted = await attemptForSession.createAccessToken({
          scope: candidate.scope,
        })
      } catch (error) {
        tried.push({ profile: candidate.profile, ok: false, error: message(error) })
        continue
      }
      const verification = await verifyStoredToken(minted.token)
      tried.push({ profile: candidate.profile, ok: verification.ok, missingScopes: verification.missingScopes })
      if (!verification.ok) continue

      const user = await new CnbApi({ token: async () => minted.token, api: apiOrigin, timeoutMs: requestTimeoutMs })
        .me()
        .catch(() => probe.user)
      await writeRecord({
        token: minted.token,
        tokenId: minted.tokenId ?? null,
        description: minted.description,
        tokenName: minted.description,
        expiredAt: minted.expiredAt ?? null,
        loginAt: new Date().toISOString(),
        user: user ?? probe.user ?? null,
        scope: candidate.scope.join(','),
        scopeProfile: candidate.profile,
        session: attemptForSession.session,
        sessionSavedAt: new Date().toISOString(),
        // A re-mint replays an existing session, so it keeps that session's original
        // expiry rather than restarting it.
        sessionExpiresAt: record?.sessionExpiresAt ?? attemptForSession.sessionExpiry?.expiresAt ?? null,
        sessionMaxAgeSeconds: record?.sessionMaxAgeSeconds ?? attemptForSession.sessionExpiry?.maxAgeSeconds ?? null,
        cookieName: record?.cookieName ?? attemptForSession.sessionExpiry?.name ?? null,
        // A re-mint refreshes the account already in use; it must not mint a new vault
        // entry when the identity is not one the vault could match (an imported token
        // whose `/user` answer lacks a username, say).
        accountId: record?.accountId,
        remintReason: input.reason ?? 'expired',
      })
      identity = user ?? null
      return { ok: true, profile: candidate.profile, tried }
    }
    return {
      ok: false,
      reason: '会话有效，但签出的令牌都读不到账号（账号角色限制了可授予的权限）',
      tried,
    }
  }

  async function logout() {
    attempt = null
    identity = null
    api = null
    const outcome = await signOut()
    const next = await status()
    // Say what happened and what survived: with a vault, "已退出登录" alone is
    // ambiguous about whether the other accounts are still there.
    return { ...next, logout: outcome }
  }

  /**
   * Accept a token minted outside this panel (console, CI, ambient env).
   *
   * The token is probed before it is stored, and the probe deliberately reads
   * both the identity and the repository list: a token minted without levels
   * answers `/user` differently from `/user/repos`, so one call would hide the
   * commonest failure.
   * @param {{ token: string }} input
   */
  async function importToken(input) {
    const token = asString(input.token)
    if (token === undefined) throw new CnbError('令牌不能为空')
    const probe = new CnbApi({
      token: async () => token,
      api: apiOrigin,
      timeoutMs: requestTimeoutMs,
      web: webOrigin,
      session: async () => (await readRecord())?.session,
    })
    const user = await probe.me()
    let repos
    try {
      repos = await probe.myRepos({ pageSize: 1 })
    } catch (error) {
      throw new CnbError(`令牌可用，但读取仓库失败：${message(error)}`, { body: { user } })
    }
    const payload = {
      token,
      description: 'dsh-cnb plugin (imported)',
      expiredAt: null,
      loginAt: new Date().toISOString(),
      user,
      scope: null,
      scopeProfile: 'imported',
      repositories: repos.total,
    }
    const saved = await writeRecord(payload, { keepActive: input.keepActive === true })
    // 添加模式不改当前身份：变量里留着的仍是切换前那个账号。
    if (saved.keptActive === null || saved.keptActive === undefined) identity = user
    return {
      login: summarizeLogin(payload),
      repositoryTotal: repos.total,
      keptActive: saved.keptActive ?? null,
      // Importing a token is a sign-in like any other: it joins the vault, and the
      // answer says which entry it landed on and whether an account was switched.
      accountId: saved.id,
      created: saved.created,
      previousAccountId: saved.replaced,
    }
  }

  /** @param {{ token: string, user?: unknown, description?: string, expiredAt?: string | null, loginAt?: string }} payload */
  function summarizeLogin(payload) {
    return {
      description: payload.description ?? null,
      expiredAt: payload.expiredAt ?? null,
      loginAt: payload.loginAt ?? null,
      user: payload.user ?? null,
    }
  }

  // ------------------------------------------------------------- repositories

  /**
   * Repositories the account can reach, newest first, annotated with whether a
   * dev environment already exists for the current user.
   */
  async function listRepositories(options = {}) {
    const search = asString(options.search)
    const page = Math.max(1, Math.round(asNumber(options.page, 1)))
    const pageSize = Math.min(100, Math.max(1, Math.round(asNumber(options.pageSize, 30))))
    const cnb = client()
    const [{ items, total }, workspaces] = await Promise.all([
      cnb.myRepos({ page, pageSize, search }),
      cnb.workspaces({ page: 1, pageSize: 100 }).catch(() => ({ items: [] })),
    ])
    const running = new Map()
    for (const workspace of workspaces.items) {
      if (workspace?.slug === undefined) continue
      const bucket = running.get(workspace.slug) ?? []
      bucket.push({
        sn: workspace.sn,
        pipelineId: workspace.pipeline_id,
        branch: workspace.branch,
        status: workspace.status,
        createTime: workspace.create_time,
        duration: workspace.duration,
      })
      running.set(workspace.slug, bucket)
    }
    return {
      page,
      pageSize,
      total,
      items: items.map((repo) => ({
        slug: repo.path ?? repo.name,
        id: repo.id,
        name: repo.name,
        visibility: repo.visibility_level,
        description: repo.description ?? '',
        updatedAt: repo.updated_at ?? repo.last_updated_at ?? null,
        webUrl: repo.web_url ?? null,
        defaultBranch: null,
        openIssues: repo.open_issue_count ?? 0,
        openPulls: repo.open_pull_request_count ?? 0,
        stars: repo.star_count ?? 0,
        language: repo.languages?.language ?? null,
        environments: running.get(repo.path ?? '') ?? [],
      })),
    }
  }

  /** Detailed status: repo meta, latest builds, environments, workspace button. */
  async function repositoryStatus(input) {
    const repo = requireRepo(input.repo)
    const cnb = client()
    const [info, builds, workspaces] = await Promise.all([
      cnb.repo(repo),
      cnb.buildLogs(repo, { page: 1, pageSize: 5 }).catch((error) => ({ items: [], total: 0, error: message(error) })),
      cnb.workspaces({ page: 1, pageSize: 20, slug: repo }).catch((error) => ({ items: [], total: 0, error: message(error) })),
    ])
    const defaultBranch = await defaultBranchOf(cnb, repo)
    const workspace = await readWorkspaceButton(repo, defaultBranch).catch(() => null)
    return {
      repo,
      info: {
        id: info?.id ?? null,
        name: info?.name ?? repo,
        visibility: info?.visibility_level ?? null,
        description: info?.description ?? '',
        createdAt: info?.created_at ?? null,
        updatedAt: info?.updated_at ?? null,
        defaultBranch: defaultBranch ?? null,
        openIssues: info?.open_issue_count ?? 0,
        openPulls: info?.open_pull_request_count ?? 0,
        stars: info?.star_count ?? 0,
        forks: info?.fork_count ?? 0,
        language: info?.languages?.language ?? null,
        webUrl: `${webOrigin}/${repo}`,
      },
      builds,
      environments: workspaces.items ?? [],
      workspace,
    }
  }

  /**
   * Read `.cnb/settings.yml` and project the dev-environment launch button.
   * @param {string} repo @param {string | undefined} branch
   */
  async function readWorkspaceButton(repo, branch) {
    const cnb = client()
    const refs = [branch, 'main', 'master'].filter((value, index, all) => value !== undefined && all.indexOf(value) === index)
    let lastError = null
    for (const ref of refs) {
      try {
        const file = await cnb.fileAt(repo, '.cnb/settings.yml', ref)
        if (file.text === null) continue
        const parsed = parseMiniYaml(file.text)
        return { ref, found: true, config: readWorkspaceConfig(parsed) }
      } catch (error) {
        lastError = error
        if (error instanceof CnbError && (error.status === 404 || error.status === 406)) continue
        if (error instanceof CnbError && error.errcode === 404) continue
      }
    }
    return { ref: branch ?? null, found: false, config: null, error: lastError === null ? null : message(lastError) }
  }

  /**
   * Create a repository in an organization.
   *
   * Needs `group-resource:rw`; there is no repo-scoped alternative, because the
   * repository does not exist yet. A token without it is told what to change
   * rather than just refused.
   * @param {{ slug?: string, org?: string, name: string, visibility?: string, description?: string }} input
   */
  async function createRepository(input) {
    const slug = requireSlug(input.slug ?? input.org, '组织')
    const repoName = requireRepoName(input.name)
    try {
      const created = await client().createRepo(slug, {
        name: repoName,
        visibility: asString(input.visibility) ?? 'private',
        description: asString(input.description) ?? '',
      })
      return { repository: created, slug: `${slug}/${repoName}` }
    } catch (error) {
      if (!isMissingScope(error, 'group-resource')) throw error
      throw new CnbError(
        `新建仓库需要 group-resource:rw，当前令牌没有这项权限。` +
          '请在 CNB 令牌页为令牌勾选「组织-资源」的读写，或在本面板重新扫码取得全权限令牌。',
        { status: error.status, errcode: error.errcode },
      )
    }
  }

  /** @param {{ repo: string }} input */
  async function deleteRepository(input) {
    const repo = requireRepo(input.repo)
    if (input.confirm !== true) throw new CnbError(`删除 ${repo} 需要显式确认（confirm: true）`)
    try {
      await client().deleteRepo(repo)
      return { deleted: repo }
    } catch (error) {
      // The platform refuses Open API deletion under a root group; explain that in
      // the panel's own words instead of forwarding a sentence about root admins.
      if (error instanceof CnbError && error.errcode === 9) {
        throw new CnbError(
          `${repo} 位于根组织下，CNB 不允许通过 Open API 删除（errcode 9）。` +
            '插件已尝试用登录会话走控制台接口；仍失败说明会话未保存或不是该组织管理员。' +
            '请先扫码登录，或到仓库 Settings 页手动删除。',
          { body: error.body },
        )
      }
      throw error
    }
  }

  // ------------------------------------------------------- 仓库清理（批量 / 自动）

  /**
   * 一页页读完全部仓库。
   *
   * 清理必须看见**全部**仓库：只看第一页会让「该删的没删」看起来像规则没生效。
   * `myRepos` 带 `x-cnb-total`，所以能停下来；拿不到 total 时按「这页不满 100」
   * 收尾，避免翻到平台报错。
   * @param {{ pageSize?: number, maxPages?: number }} [options]
   */
  async function loadAllRepositories(options = {}, cnb = client()) {
    const pageSize = Math.min(100, Math.max(1, Math.round(asNumber(options.pageSize, 100))))
    const maxPages = Math.max(1, Math.round(asNumber(options.maxPages, 20)))
    // 环境映射一次就够：清理判断只要「有没有环境在跑」，不需要每个仓库单独问。
    // 走 `environmentsOfRepos` 而不是在这里再抄一遍，是因为那套映射现在有两个
    // 调用方（这里与显式列表那条路），抄两份必然有一天对不上。
    const running = await environmentsOfRepos(undefined, cnb)
    const rows = []
    for (let page = 1; page <= maxPages; page += 1) {
      const { items, total } = await cnb.myRepos({ page, pageSize })
      for (const repo of items) {
        const slug = asString(repo.path) ?? asString(repo.name)
        if (slug === undefined) continue
        rows.push({
          slug,
          id: repo.id,
          name: repo.name,
          visibility: repo.visibility_level,
          description: repo.description ?? '',
          updatedAt: repo.updated_at ?? repo.last_updated_at ?? null,
          createdAt: repo.created_at ?? null,
          webUrl: repo.web_url ?? null,
          defaultBranch: repo.default_branch ?? null,
          environments: running.get(slug) ?? [],
        })
      }
      if (items.length === 0) break
      if (total > 0 && page * pageSize >= total) break
      if (items.length < pageSize) break
    }
    return rows
  }

  /**
   * 当前正在承载云网关的仓库（以及本进程跑在里面的那个仓库）。
   *
   * 两个来源都要看：内存状态只在本次进程有效（桌面端每次启动都是新进程），
   * 所以配置里的 provider 是主要依据；`CNB_REPO_SLUG` 指的是 dsh 自己所在的仓库，
   * 把它删掉等于把正在跑的这一套连根拔掉。
   * @returns {string[]}
   */
  function cleanupProtection() {
    const out = []
    const push = (value) => {
      const repo = asString(value)
      if (repo !== undefined && /^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(repo)) out.push(repo)
    }
    for (const repo of assistant.protectedRepos()) push(repo)
    push(cloudState.repo)
    push(routeRepositoryFromConfig())
    push(process.env.CNB_REPO_SLUG)
    return [...new Set(out)]
  }

  /**
   * 清理设置存在哪。
   *
   * 放进 credentials 的**普通值**（不是 grant 记录）：它不是密钥，但凭证库是
   * 桌面端/无头进程都能找到的、不随 profile patch 被覆盖的那一层存储。
   * 写不进凭证库时退回文件（`$DSH_HOME/dsh-cnb/cleanup.json`），再不行就只在
   * 本次进程里有效 —— 三种落点都试过才放弃，且结果会说清用的是哪一种。
   */
  const CLEANUP_SETTING_REF = 'DSH_CNB_CLEANUP'

  /**
   * 「项目地址守护」里用户勾选的仓库清单。
   *
   * 为什么要存：`workspace/list` 只告诉我们**当前有环境在跑**的仓库，
   * 但它回答不了「用户想守谁」——环境停了之后那个仓库就从列表里消失，
   * 勾选状态也就丢了。所以把选择单独记一份，环境重启后按这份清单恢复展示。
   *
   * 仅显式保存的仓库参与自愈；未设置或空数组都不启动普通环境。
   */
  const GATEWAY_WATCH_REF = 'DSH_CNB_GATEWAY_WATCH'

  /**
   * 清理时的并发上限。
   *
   * 串行删一两百个目标要几分钟：面板一直转圈，定时器还可能和下一跳重叠。
   * 4 路并发把常见的清理压到几秒，又远低于会引起平台限流的量级。
   *
   * 与 `ISSUE_PROXY_CONCURRENCY` 分开命名：那个限的是一次性容器的并发，
   * 这个限的是删除接口的并发，两者互不相干，改一个不该动另一个。
   */
  const CLEANUP_CONCURRENCY = 4

  function cleanupSettingFile() {
    const home = harnessHome()
    if (home === undefined) return null
    return joinPath(home, 'dsh-cnb', 'cleanup.json')
  }

  /** @param {unknown} value */
  function parseCleanupSetting(value) {
    if (value === undefined || value === null) return {}
    if (typeof value === 'object') return value
    if (typeof value !== 'string' || value.trim() === '') return {}
    try {
      const parsed = JSON.parse(value)
      return parsed !== null && typeof parsed === 'object' ? parsed : {}
    } catch {
      return {}
    }
  }

  // 自愈会消耗账号额度。旧版全局地址收藏不自动变成任何账号的启动授权。
  async function currentAccountId() {
    return accountIdOfRecord(await readRecord())
  }

  function accountIdOfRecord(record) {
    const username = asString(record?.user?.username)
    const identity = username ? 'user:' + username.toLowerCase() : record?.token || record?.session || process.env.CNB_TOKEN
    if (!record?.accountId && !identity) return null
    return record?.accountId ?? accountIdFor(identity)
  }

  async function watchRef() {
    const id = await currentAccountId()
    if (!id) return null
    return `${GATEWAY_WATCH_REF}_${id.replace('-', '_')}`
  }

  /**
   * 读「项目地址守护」的仓库清单。
   *
   * 没存过时返回 `null`（表示还没选过，面板可以给个默认：只守网关），
   * 存过空数组则原样返回空数组（用户明确取消全部）。
   * @returns {Promise<string[] | null>}
   */
  async function readWatchList() {
    try {
      const credentials = await credentialsService({ timeoutMs: 15_000 })
      const ref = await watchRef()
      if (!ref) return null
      const found = await credentials.resolve(ref)
      if (found?.value === undefined) return null
      const parsed = JSON.parse(found.value)
      if (!Array.isArray(parsed)) return null
      return parsed.map((item) => String(item)).filter((item) => item !== '')
    } catch {
      return null
    }
  }

  /** 写回当前账号的清单，空数组表示只守网关。 */
  async function writeWatchList(list) {
    try {
      const credentials = await credentialsService({ timeoutMs: 15_000 })
      const ref = await watchRef()
      if (!ref) throw new CnbError('请先登录 CNB')
      const clean = [...new Set(list.map((item) => String(item).trim()).filter((item) => item !== ''))]
      await credentials.set(ref, JSON.stringify(clean))
      return { ok: true, list: clean }
    } catch (error) {
      return { ok: false, reason: message(error) }
    }
  }

  /**
   * 读清理设置，必要时**等服务就绪**再读。
   *
   * 这是「设了自动清理却一直不清理」的根因：`apply()` 跑的时候 `credentials`
   * 常常还没挂载（桌面端每次启动都是新进程，web 下也要晚一拍），
   * `ctx.get('credentials')` 拿到 undefined，于是退回 `DEFAULT_CLEANUP_SETTINGS`
   * —— 那是 `enabled: false`。启动时读到 false，定时器就不启动；而面板后来再读时
   * 服务已就绪、读到 `enabled: true`，界面显示「已开启」。
   *
   * 结果就是最难受的那种状态：**面板说开着，实际什么都没跑**，且没有任何报错。
   * 所以这里用 `credentialsService()`（等到服务可用或超时）而不是同步取一次。
   *
   * @param {{ wait?: boolean }} [options] wait=false 时只接受已就绪的服务（面板刷新路径不想等）
   * @returns {Promise<{ settings: Record<string, any>, source: string }>}
   */
  async function readCleanupSettings(options = {}) {
    let credentials = ctx.get('credentials')
    if (credentials === undefined && options.wait !== false) {
      // 服务还没就绪：等它，但不等太久 —— 读设置不该把启动卡住。
      credentials = await credentialsService({ timeoutMs: 15_000 }).catch(() => undefined)
    }
    if (credentials !== undefined && typeof credentials.resolve === 'function') {
      try {
        const found = await credentials.resolve(CLEANUP_SETTING_REF)
        if (found?.value !== undefined) {
          return { settings: normalizeCleanupSettings(parseCleanupSetting(found.value)), source: 'credentials' }
        }
      } catch {
        // 凭证库读失败不是错误：下面还有文件与内存两层。
      }
    }
    const file = cleanupSettingFile()
    if (file !== null && existsSync(file)) {
      try {
        const parsed = JSON.parse(readFileSync(file, 'utf8'))
        return { settings: normalizeCleanupSettings(parsed), source: 'file' }
      } catch {
        // 坏文件当作没有；不要让一行 JSON 把整块功能锁死。
      }
    }
    return { settings: { ...DEFAULT_CLEANUP_SETTINGS }, source: 'default' }
  }

  /**
   * 写清理设置。三层落点按可靠性依次尝试，全都失败时只留在内存里并说明。
   * @param {Record<string, unknown>} input
   */
  async function writeCleanupSettings(input) {
    const current = await readCleanupSettings()
    const next = normalizeCleanupSettings(input, { fallback: current.settings })
    const payload = JSON.stringify({ ...DEFAULT_CLEANUP_SETTINGS, ...next })
    const tried = []
    const credentials = ctx.get('credentials')
    if (credentials !== undefined && typeof credentials.set === 'function') {
      try {
        await credentials.set(CLEANUP_SETTING_REF, payload)
        return { settings: next, storedIn: 'credentials', previous: current.settings, tried }
      } catch (error) {
        tried.push({ where: 'credentials', error: message(error) })
      }
    }
    const file = cleanupSettingFile()
    if (file !== null) {
      try {
        mkdirSync(dirnamePath(file), { recursive: true })
        writeFileSync(file, `${JSON.stringify(JSON.parse(payload), null, 2)}\n`, 'utf8')
        return { settings: next, storedIn: 'file', file, previous: current.settings, tried }
      } catch (error) {
        tried.push({ where: 'file', error: message(error) })
      }
    }
    return { settings: next, storedIn: 'memory', previous: current.settings, tried }
  }

  /**
   * 每个仓库当前的环境记录，按仓库路径索引。
   *
   * 一次 `workspace/list`（不带 slug）就能拿到全部，比逐个仓库查省得多，也不会
   * 因为某个仓库查不到就整体失败。拿不到时返回空 Map —— 调用方会把
   * 「不知道有没有环境」当成「没有」，但那个情况下删除会由平台自己拒绝，
   * 不会静默误删。
   * @param {string[]} [only] 只关心这些仓库时传入
   * @returns {Promise<Map<string, Array<Record<string, any>>>>}
   */
  async function environmentsOfRepos(only, cnb = client()) {
    const wanted = Array.isArray(only) ? new Set(only) : null
    const map = new Map()
    try {
      const list = await cnb.workspaces({ page: 1, pageSize: 100 })
      for (const workspace of list.items ?? []) {
        const slug = asString(workspace?.slug)
        if (slug === undefined || (wanted !== null && !wanted.has(slug))) continue
        const bucket = map.get(slug) ?? []
        bucket.push({
          sn: workspace.sn,
          pipelineId: workspace.pipeline_id,
          status: workspace.status,
          branch: workspace.branch,
          createTime: workspace.create_time,
        })
        map.set(slug, bucket)
      }
    } catch {
      // 环境列表读不到不该阻断删除：下面的停环境会自然跳过，删除本身交给平台判定。
    }
    return map
  }

  /**
   * 批量删除。
   *
   * 两种选择方式，**都不接受「什么都不填就全删」**：
   *   · `repos` 显式列出（面板勾选走这条）；
   *   · `filter` 按条件（前缀 / 搜索 / 只要网关仓库），先 dryRun 看清单再删。
   *
   * `confirm: true` 必须显式给 —— 这不是形式主义：一次删掉几十个仓库不可逆，
   * 而工具调用里少一个字段比少一次点击常见得多。
   *
   * @param {{
   *   repos?: string[], filter?: { prefix?: string, search?: string, gatewayOnly?: boolean },
   *   confirm?: boolean, dryRun?: boolean, stopEnvironments?: boolean,
   *   limit?: number, tone?: string,
   * }} [input]
   */
  async function deleteRepositories(input = {}) {
    const explicit = Array.isArray(input.repos)
      ? [...new Set(input.repos.map((entry) => asString(entry)).filter(Boolean))]
      : []
    const filter = input.filter !== undefined && typeof input.filter === 'object' ? input.filter : null
    const dryRun = input.dryRun === true || input.confirm !== true
    const protectedSet = new Set(cleanupProtection())

    let targets
    let rows = []
    if (explicit.length > 0) {
      // 显式列出的也要过一遍保护名单：删掉承载网关的那个仓库，模型会当场全断。
      const blocked = explicit.filter((repo) => protectedSet.has(repo))
      targets = explicit.filter((repo) => !protectedSet.has(repo))
      if (blocked.length > 0 && targets.length === 0) {
        throw new CnbError(
          `${blocked.join('、')} 正在承载云网关（或 dsh 自己就跑在里面），不允许批量删除。`
            + '确实要删，先在「云网关」页把 provider 切走，或直接到 cnb.cool 页面操作。',
          { body: { blocked, protectedRepos: [...protectedSet] } },
        )
      }
      /**
       * 显式列表也要知道「有没有环境在跑」。
       *
       * 不查的后果是实测过的：勾上三个仓库按删除，其中两个还有环境在跑 ——
       * 环境没停，删除要么被平台拒绝、要么留下僵尸环境记录，而用户看到的
       * 是一条没有上下文的失败。所以这里按**仓库路径**逐个查（`workspace/list`
       * 支持 `slug` 过滤），并把结果带进 rows：停环境与预演提示都要用它。
       */
      const environments = await environmentsOfRepos(targets)
      rows = targets.map((repo) => {
        const name = repoNameOf(repo)
        return {
          slug: repo,
          name,
          gateway: isGatewayRepository({ slug: repo, name }).gateway,
          environments: environments.get(repo) ?? [],
          protected: false,
        }
      })
      if (blocked.length > 0) rows.push(...blocked.map((repo) => ({ slug: repo, environments: [], protected: true })))
    } else if (filter !== null) {
      if (asString(filter.prefix) === undefined && asString(filter.search) === undefined && filter.gatewayOnly !== true) {
        throw new CnbError(
          '按条件批量删除至少要给一个条件：filter.prefix、filter.search，或 filter.gatewayOnly: true。'
            + '无条件删除整个账号的仓库不在这个操作的能力范围内 —— 用 repos 显式列出。',
        )
      }
      const all = await loadAllRepositories({ maxPages: 20 })
      rows = all
        .filter((repo) => matchesFilter(repo, filter))
        .map((repo) => ({ ...repo, protected: protectedSet.has(repo.slug) }))
    } else {
      throw new CnbError('需要 repos（显式列表）或 filter（条件选择）之一；不给定位方式的批量删除等于全删，不提供')
    }

    const deletable = rows.filter((row) => row.protected !== true)
    const limit = Math.max(1, Math.round(asNumber(input.limit, CLEANUP_MAX_PER_RUN)))
    const planned = deletable.slice(0, limit)

    if (dryRun) {
      /**
       * 预演也要说清「哪些仓库还有环境在跑」。
       *
       * 不说的话，用户点确认时才第一次知道「还要先停环境」—— 而删除是不可逆的，
       * 那一刻已经没有「再想想」的余地了。这里把它提前。
       */
      const withLive = planned
        .filter((row) => Array.isArray(row.environments) && row.environments.some((workspace) => String(workspace?.status ?? '').startsWith('running')))
        .map((row) => row.slug)
      return {
        dryRun: true,
        // 没确认时不执行，只说会删什么 —— 面板的「预览」按钮走这条。
        // `planned` 是清单，`willDelete` 是数量：面板两样都要（列出来 + 算总数）。
        planned: planned.map((row) => row.slug),
        plannedCount: planned.length,
        willDelete: planned.length,
        deferred: deletable.length - planned.length,
        // 这些会在删除前先被停掉环境（除非 stopEnvironments: false）。
        stopFirst: input.stopEnvironments === false ? [] : withLive,
        protected: rows.filter((row) => row.protected === true).map((row) => row.slug),
        protectedRepos: [...protectedSet],
        note: input.confirm !== true
          ? '这是预演：没有传 confirm: true，什么都没有删。确认后在同一个操作里传 confirm: true。'
          : null,
      }
    }

    const results = []
    /**
     * 批量删除同样限流并发 —— 这里和自动清理是两条独立路径，用户手点几十个
     * 仓库时也要等得起。串行 30 个仓库约 3~6 秒，并发后一般不到 1 秒。
     */
    const gate = new Semaphore(CLEANUP_CONCURRENCY)
    await Promise.all(planned.map(async (row) => {
      const release = await gate.acquire()
      try {
        // 环境还在跑就先停掉：环境不停，仓库删除会被平台拒绝（或留下僵尸环境记录）。
        if (input.stopEnvironments !== false && Array.isArray(row.environments) && row.environments.length > 0) {
          for (const workspace of row.environments) {
            if (!String(workspace?.status ?? '').startsWith('running')) continue
            await closeEnvironment({ sn: workspace.sn, pipelineId: workspace.pipelineId, repo: row.slug })
              .catch(() => null)
          }
        }
        await client().deleteRepo(row.slug)
        results.push({ repo: row.slug, ok: true })
      } catch (error) {
        results.push({ repo: row.slug, ok: false, error: message(error) })
      } finally {
        release()
      }
    }))
    const summary = summarizeBulkDelete({ planned: planned.map((row) => row.slug), results })
    cleanupState.lastBulk = { at: new Date().toISOString(), ...summary }
    return {
      ...summary,
      deferred: deletable.length - planned.length,
      protected: rows.filter((row) => row.protected === true).map((row) => row.slug),
      protectedRepos: [...protectedSet],
      results,
    }
  }

  /**
   * 自动清理跑一轮。
   *
   * 「自动」分成两半，缺一不可：
   *   1. **本进程内的定时器** —— 面板开着、dsh 在跑时才有效；
   *   2. **外部 crontab**（`cleanup.setup` 生成）—— dsh 关掉之后仍然有效。
   *
   * 只有第 1 半是常见的假自动化：进程一停就什么都没发生，而界面上看起来「已开启」。
   * 所以状态里会把两条路径各自是否就绪都报出来。
   *
   * @param {{ settings?: Record<string, unknown>, now?: Date, apply?: boolean, dryRun?: boolean }} [input]
   */
  async function cleanupCycle(input = {}) {
    const stored = await readCleanupSettings()
    const settings = input.settings === undefined
      ? stored.settings
      : normalizeCleanupSettings(input.settings, { fallback: stored.settings })
    const now = input.now ?? new Date()
    const dryRun = input.dryRun === true || settings.dryRun === true || input.apply === false
    let repositories
    try {
      repositories = await loadAllRepositories({ maxPages: 20 })
    } catch (error) {
      return {
        at: now.toISOString(),
        settings,
        source: stored.source,
        error: message(error),
        scanned: 0,
        deleted: [],
        skipped: [],
        dryRun,
        ok: false,
      }
    }
    const plan = planRepositoryCleanup({
      repositories,
      settings,
      activeRepo: asString(cloudState.repo) ?? routeRepositoryFromConfig(),
      extraProtected: cleanupProtection(),
      selfRepo: asString(process.env.CNB_REPO_SLUG),
      now,
      limit: CLEANUP_MAX_PER_RUN,
    })
    if (!settings.enabled && input.force !== true) {
      /**
       * 仓库那条没开，但环境记录那条**是独立开关、默认开着**。
       *
       * 合并成一个「disabled」会让人以为「全都没跑」，而实际上环境记录还在被清。
       * 所以这里两条各自判断，返回里也分开报告。
       */
      const envPlan = settings.environments === true ? await planEnvironmentCleanup(settings, now) : null
      return {
        at: now.toISOString(),
        settings,
        source: stored.source,
        dryRun: true,
        disabled: true,
        // 仓库侧没删；环境侧如果开着，下面 applyEnvironmentPlan 仍然会执行。
        ...(envPlan === null || dryRun ? {} : { environments: await applyEnvironmentPlan(envPlan, settings) }),
        scanned: plan.summary.scanned,
        plan,
        deleted: [],
        skipped: plan.kept.map((row) => ({ repo: row.repo, code: row.code, reason: row.reason })),
        ok: true,
        note: '仓库自动清理未开启（settings.enabled=false）。这一轮只给出计划，不删仓库；'
          + (settings.environments === true
            ? '环境记录清理是单独开的、默认只清已结束的，仍会照常执行。'
            : '环境记录清理也关着。'),
      }
    }
    const deleted = []
    const failed = []
    if (!dryRun) {
      /**
       * **并发删除，但限流。**
       *
       * 串行删 200 个仓库意味着 200 次串起来的往返 —— 一次清理要几分钟，
       * 面板转圈、定时器也可能与下一跳重叠。这里用 4 路并发：比串行快一个量级，
       * 又不会把平台打到限流（一次几百个并发请求才是真正的风险）。
       *
       * 先用 `repositories` 建一张 slug → 环境 的表，避免在并发体里对大数组
       * 反复 `find`（那是 O(n²)）。
       */
      const liveBySlug = new Map(repositories.map((repo) => [repo.slug, repo.environments ?? []]))
      const gate = new Semaphore(CLEANUP_CONCURRENCY)
      await Promise.all(plan.candidates.map(async (row) => {
        const release = await gate.acquire()
        try {
          /**
           * **不停环境，也不删还有环境在跑的仓库。**
           *
           * 这里原先会在删除前把运行中的环境停掉（`deleteRunning` 打开时）。
           * 那是错的：自动清理不该主动去停一个可能有人正在用的环境 ——
           * 「环境开着就受保护，关掉后才可清理」是明确的规则，不是启发式。
           *
           * `judgeRepository` 已经把这类仓库排除在候选之外；这里再确认一次，
           * 因为候选与执行之间的时间窗口里，环境可能刚被谁启动。
           */
          const live = liveBySlug.get(row.repo) ?? []
          if (live.some((workspace) => String(workspace?.status ?? '').startsWith('running'))) {
            failed.push({ repo: row.repo, error: '环境刚被启动，跳过（关掉后才会清理）' })
            return
          }
          await client().deleteRepo(row.repo)
          deleted.push(row.repo)
        } catch (error) {
          failed.push({ repo: row.repo, error: message(error) })
        } finally {
          release()
        }
      }))
    }
    /**
     * 环境记录那一半。
     *
     * 顺序是刻意的：**先删仓库，再清环境记录**。反过来的话，仓库删掉之后那些
     * 环境记录会变成指向已删仓库的孤儿 —— 平台可能拒绝删除（slug 不存在），
     * 于是「删了仓库但历史还挂着一堆死记录」。先删仓库时它的环境记录会跟着失效，
     * 这一轮清不到，下一轮就干净了。
     */
    const environments = settings.environments === true
      ? await applyEnvironmentPlan(await planEnvironmentCleanup(settings, now), settings)
      : null
    const result = {
      at: now.toISOString(),
      settings,
      source: stored.source,
      dryRun,
      scanned: plan.summary.scanned,
      deleted,
      failed,
      environments,
      skipped: plan.kept.map((row) => ({ repo: row.repo, code: row.code, reason: row.reason })),
      plan: {
        candidates: plan.candidates.map((row) => ({ repo: row.repo, ageHours: row.ageHours, reason: row.reason })),
        deferred: plan.deferred.length,
        summary: plan.summary,
      },
      ok: failed.length === 0 && (environments === null || (environments.failed ?? []).length === 0),
    }
    cleanupState.lastRun = {
      at: result.at,
      deleted: deleted.length,
      failed: failed.length,
      dryRun,
      environmentsDeleted: environments?.deleted?.length ?? 0,
      environmentsFailed: environments?.failed?.length ?? 0,
    }
    return result
  }

  /**
   * 环境记录清理的计划。
   *
   * 数据来源是 `workspace/list`（账号级），不是每个仓库去查 —— 一次调用就够，
   * 而且它本来就带 `status` / `create_time` / `slug`，判据要的字段都在里面。
   *
   * 读不到列表时返回一个空计划而不是抛错：清理是附带功能，不该让整轮失败。
   * @param {ReturnType<typeof normalizeCleanupSettings>} settings
   * @param {Date} now
   */
  async function planEnvironmentCleanup(settings, now) {
    /** 当前这个进程自己所在的环境：删它等于把正在跑的这套停掉。 */
    const activeSn = asString(process.env.CNB_PIPELINE_ID)
      ?? asString(process.env.CNB_BUILD_SN)
      ?? null
    let workspaces = []
    let readError = null
    try {
      /**
       * **必须翻页读完**，不能只取第一页。
       *
       * 实测：`workspace/list` 一页 100 条，而环境记录会累积到几百条。只读第一页
       * 的症状是「点一次清掉 48 条，再点一次又能清 16 条，第三次还有」——
       * 看起来像清理没生效，实际是每次只看见了一页。用户不可能知道该点几次。
       *
       * 翻页在 `page * pageSize >= total` 时停；拿不到 total 就按「这页不满」收尾。
       */
      const pageSize = 100
      for (let page = 1; page <= 20; page += 1) {
        const list = await client().workspaces({ page, pageSize })
        const items = list.items ?? []
        workspaces.push(...items)
        const total = Number(list.total ?? 0)
        if (items.length === 0) break
        if (total > 0 && page * pageSize >= total) break
        if (items.length < pageSize) break
      }
    } catch (error) {
      readError = message(error)
    }
    const plan = planWorkspaceCleanup({
      workspaces,
      settings,
      protectedRepos: cleanupProtection(),
      activeSn,
      now,
      limit: CLEANUP_MAX_PER_RUN,
    })
    return { ...plan, activeSn, readError, workspaces }
  }

  /**
   * 按计划清掉环境记录。
   *
   * 用 `deleteWorkspace`（`/workspace/delete`）而不是停环境：`closed` 的记录已经
   * 停了，要删的是那条历史。这个接口需要 `account-engage:rw`；缺权限时逐条记成
   * 失败并说明，而不是静默跳过 —— 否则用户会以为「清干净了」。
   *
   * @param {Awaited<ReturnType<typeof planEnvironmentCleanup>>} plan
   * @param {ReturnType<typeof normalizeCleanupSettings>} settings
   */
  async function applyEnvironmentPlan(plan, settings) {
    const deleted = []
    const failed = []
    if (settings.dryRun === true) {
      return {
        dryRun: true,
        planned: plan.candidates.map((row) => row.sn),
        plannedCount: plan.candidates.length,
        deleted,
        failed,
        deferred: plan.deferred.length,
        skipped: plan.kept.map((row) => ({ sn: row.sn, repo: row.repo, code: row.code, reason: row.reason })),
        activeSn: plan.activeSn,
        readError: plan.readError,
      }
    }
    // 与仓库那半边同样的理由：串行删几百条记录会让一次清理拖上几分钟。
    const gate = new Semaphore(CLEANUP_CONCURRENCY)
    await Promise.all(plan.candidates.map(async (row) => {
      const release = await gate.acquire()
      try {
        await client().deleteWorkspace({
          sn: row.sn,
          ...(String(row.sn).includes('-') ? {} : { pipelineId: row.sn }),
        })
        deleted.push(row.sn)
      } catch (error) {
        failed.push({ sn: row.sn, repo: row.repo, error: message(error) })
      } finally {
        release()
      }
    }))
    return {
      dryRun: false,
      planned: plan.candidates.map((row) => row.sn),
      plannedCount: plan.candidates.length,
      deleted,
      failed,
      deferred: plan.deferred.length,
      skipped: plan.kept.map((row) => ({ sn: row.sn, repo: row.repo, code: row.code, reason: row.reason })),
      activeSn: plan.activeSn,
      readError: plan.readError,
      hint: failed.length === 0
        ? null
        : '删除环境记录只有账号级接口，需要 account-engage:rw；缺这项权限时重扫一次拿全权限令牌。',
    }
  }

  /**
   * 单独跑一轮环境记录清理（面板上的「清掉已结束的环境记录」按钮走这条）。
   *
   * 为什么不复用 `cleanupCycle`：那条会连带删仓库，而用户在这里的意图只有
   * 「列表太长了，把结束的那些收掉」。把两件事绑在一个按钮上，早晚会有人
   * 只是想清列表却删了仓库。
   *
   * @param {{ dryRun?: boolean, force?: boolean, settings?: Record<string, unknown> }} [input]
   */
  async function environmentCleanup(input = {}) {
    const stored = await readCleanupSettings()
    const settings = input.settings === undefined
      ? stored.settings
      : normalizeCleanupSettings(input.settings, { fallback: stored.settings })
    const now = new Date()
    const plan = await planEnvironmentCleanup(
      { ...settings, dryRun: input.dryRun === true || settings.dryRun === true },
      now,
    )
    const result = await applyEnvironmentPlan(plan, {
      ...settings,
      dryRun: input.dryRun === true || settings.dryRun === true,
    })
    return {
      at: now.toISOString(),
      settings: {
        environments: settings.environments,
        envScope: settings.envScope,
        envMaxAgeHours: settings.envMaxAgeHours,
      },
      ...result,
      // 读列表失败要单独说清：那种情况下计划是空的，看起来像「没什么可清」。
      ...(plan.readError === null ? {} : { readError: plan.readError }),
      summary: plan.summary,
    }
  }

  /** 自动清理的状态快照：设置、保护名单、上次跑的结果、定时器是否在跑。 */
  async function cleanupStatus() {
    const stored = await readCleanupSettings()
    const activeRepo = asString(cloudState.repo) ?? routeRepositoryFromConfig()
    return {
      settings: stored.settings,
      source: stored.source,
      timer: cleanupState.timer ?? null,
      lastRun: cleanupState.lastRun ?? null,
      lastBulk: cleanupState.lastBulk ?? null,
      protectedRepos: cleanupProtection(),
      activeRepo,
      environmentCleanup: {
        enabled: stored.settings.environments === true,
        scope: stored.settings.envScope,
        maxAgeHours: stored.settings.envMaxAgeHours,
      },
      limits: { maxPerRun: CLEANUP_MAX_PER_RUN },
      defaults: DEFAULT_CLEANUP_SETTINGS,
      note: '仓库自动删除默认关闭：删除不可逆，装上插件不该替人做这个决定。'
        + '环境记录那条相反 —— 默认就清已结束的（不承载数据，留着只是让列表变长），运行中的永远不动。'
        + '开启后本进程内会定时执行，进程停掉后靠 .cnb.yml 里的 crontab 继续（cleanup.setup 生成）。',
    }
  }

  /**
   * 生成外部 crontab 片段：dsh 关掉之后仍然按计划清理。
   *
   * 和保活那套不同，这里不需要容器里跑 shell 脚本 —— 清理是一次 OpenAPI 调用，
   * 用 `curl` 就够了。但**令牌必须留在仓库的 secret 里**，所以片段里读的是
   * `$CNB_CLEANUP_TOKEN`，并说明去哪个页面配。
   *
   * @param {{ repo?: string, intervalMinutes?: number, apply?: boolean }} [input]
   */
  async function cleanupSetup(input = {}) {
    const stored = await readCleanupSettings()
    const repo = asString(input.repo) ?? asString(process.env.CNB_REPO_SLUG)
    const interval = Math.min(1440, Math.max(5, Math.round(asNumber(input.intervalMinutes, stored.settings.intervalMinutes))))
    const snapshot = await cleanupStatus()
    // 片段必须带上**当前设置与当前保护名单**：只带间隔的话，云端会按默认值判断，
    // 而面板按用户设置判断 —— 两套阈值，最危险的那种失配。
    const snippet = buildCleanupCrontab({
      repo,
      intervalMinutes: interval,
      settings: stored.settings,
      activeRepo: snapshot.activeRepo,
      extraProtected: snapshot.protectedRepos,
    })
    return {
      intervalMinutes: interval,
      settings: stored.settings,
      settingsSource: stored.source,
      protectedRepos: snapshot.protectedRepos,
      snippet,
      status: snapshot,
      note: repo === undefined
        ? '把 repo 指定为 dsh 自己所在的仓库，片段才能落到能跑 cron 的那个 .cnb.yml 里。'
        : '把片段并进 ' + repo + ' 的 .cnb.yml，并在仓库 secret 里配 CNB_CLEANUP_TOKEN（需要一个能删仓库的令牌）。'
          + (stored.settings.enabled === true ? '' : ' 注意：设置里自动删除仍是关闭的，云端会照这一份判断执行 —— 片段里 bake 的是当前设置，改完设置要重新生成。'),
    }
  }

  /**
   * 清理用的 crontab 片段。
   *
   * 这里必须落**能真的删**的脚本。只打一行「该清理了」再退出，看起来「已部署」，
   * 实际什么都没发生 —— 那是 `autokeep.js` 顶部记过的同一种失败，不该再犯一次。
   *
   * 所以 stage 里跑的是 `cleanupDaemonScript()` 生成的 node 脚本：判据用的常量
   * 与 `lib/cleanup.js` 同源，并由 `cleanup-script.test.mjs` 逐条比对两边结论。
   * 不用 shell 解析 JSON 是因为字段一多就错位；不用 python 是因为镜像里没有
   * （这条教训写在 `autokeep.js` 里）。node 一定在 —— 网关脚手架就是拿它起的。
   *
   * @param {{ repo?: string, intervalMinutes: number, settings?: Record<string, unknown>, activeRepo?: string | null, extraProtected?: string[] }} input
   */
  function buildCleanupCrontab(input) {
    const minutes = input.intervalMinutes
    const script = cleanupDaemonScript({
      settings: input.settings ?? DEFAULT_CLEANUP_SETTINGS,
      activeRepo: input.activeRepo ?? null,
      extraProtected: input.extraProtected ?? [],
      selfRepo: asString(process.env.CNB_REPO_SLUG) ?? null,
      activeSn: asString(process.env.CNB_PIPELINE_ID) ?? asString(process.env.CNB_BUILD_SN) ?? null,
      apiOrigin,
    })
    /**
     * 脚本用 base64 带进 stage，而不是 heredoc。
     *
     * 这不是偏执：YAML 的块标量要求每一行都缩进（这里 12 格），而 shell 的 heredoc
     * 结束符必须顶格 —— 两边的规则直接冲突。实测把结束符放在第 0 列会让整份
     * `.cnb.yml` 报 `Implicit keys need to be on a single line`，也就是说
     * 「生成成功、仓库里的文件根本解析不了」。`<<-` 能接受 **tab** 缩进的结束符，
     * 但那要求缩进用 tab，与 YAML「缩进只能空格」又冲突。
     *
     * base64 一次绕开全部引号、缩进与转义问题，且只依赖 node —— 镜像里一定有
     * （网关脚手架就是 `node serve.mjs` 起的）。
     */
    const encoded = Buffer.from(script, 'utf8').toString('base64')
    return [
      '# 由 dsh-cnb 生成：云网关仓库自动清理（dsh 不在跑的时候靠这条继续）',
      '#',
      '# 需要在仓库 secret 里配 CNB_CLEANUP_TOKEN：一个能删除仓库的令牌。',
      '# 这个令牌只用于清理，别拿登录用的那个 —— 它会被写进流水线环境。',
      '#',
      '# 判据与面板里的「现在跑一轮」是同一组常量（lib/cleanup.js），',
      '# 所以云端删什么、面板删什么，永远一致。',
      '#',
      '# 根组织下的仓库跨不过 Open API 的 errcode 9；那些会记成',
      '# DSH_CLEANUP_FAILED，需要打开面板用登录会话删（面板会自动改走控制台接口）。',
      '$:',
      '  crontab:',
      `    - cron: "*/${minutes} * * * *"`,
      '      stages:',
      '        - name: dsh-cnb cleanup tick',
      '          script: |',
      '            set -u',
      '            if [ -z "${CNB_CLEANUP_TOKEN:-}" ]; then',
      '              echo "DSH_CLEANUP_SKIP=no token; configure CNB_CLEANUP_TOKEN in repo secrets"',
      '              exit 0',
      '            fi',
      '            echo "DSH_CLEANUP_TICK=$(date -u +%Y-%m-%dT%H:%M:%SZ)"',
      '            tmp=$(mktemp)',
      '            # 脚本本体是 base64：避开了 heredoc 与 YAML 缩进的冲突（见生成器注释）。',
      `            node -e "require('node:fs').writeFileSync(process.argv[1],Buffer.from(process.argv[2],'base64'))" "$tmp" '${encoded}'`,
      '            node "$tmp" || echo "DSH_CLEANUP_EXIT=$?"',
      '            rm -f "$tmp"',
      '',
    ].join('\n')
  }


  // --------------------------------------------------------------- workspaces

  /** @param {{ repo?: string, status?: string }} [input] */
  async function listWorkspaces(input = {}) {
    const result = await client().workspaces({
      page: 1,
      pageSize: 100,
      status: asString(input.status),
      slug: asString(input.repo),
    })
    return result
  }

  /** @param {{ repo: string, branch?: string }} input */
  /**
   * Start (or reopen) a repository's dev environment.
   *
   * `branch` is mandatory for CNB — the API answers `[PARAM_MISS]branch is
   * required` for an empty body or for `ref` alone — so an omitted branch is
   * resolved from the repository's own default branch instead of being dropped.
   * That is what makes the panel's one-click "启动开发" work without the person
   * having to name a branch.
   * @param {{ repo: string, branch?: string }} input
   */
  async function openEnvironment(input, cnb = client()) {
    const repo = requireRepo(input.repo)
    let branch = asString(input.branch)
    if (branch === undefined) branch = await defaultBranchOf(cnb, repo)
    const started = await cnb.startWorkspace(repo, { branch })
    // CNB answers with `sn` only when it starts a new pipeline; reopening an
    // existing environment returns just the URL, which still carries the sn.
    const url = typeof started?.url === 'string' ? started.url : null
    const sn = typeof started?.sn === 'string' && started.sn !== '' ? started.sn : snFromUrl(url)
    // Ask for the canonical WebIDE address once the sn is known: a loading page is
    // useless to copy, the resolved entry is not. This is best effort — a pipeline
    // that has not finished yet has no address to give.
    const detail = sn === null ? null : await cnb.workspaceDetail(repo, sn).catch(() => null)
    /**
     * `business_id` 是端口预览域名前缀，`startWorkspace` 的响应里没有，只有
     * `workspace/list` 有。拿不到它就拼不出地址 —— 这正是「部署完没有对外地址」
     * 的根因之一。一次列表查询几十毫秒，值得。
     */
    let businessId = null
    if (sn !== null) {
      const listed = await cnb.workspaces({ page: 1, pageSize: 20, slug: repo }).catch(() => ({ items: [] }))
      // 只认这次启动/复用的那个 sn；不要回落到列表里别的 running 行 ——
      // 同一仓库存在旧环境时，那行可能属于另一个已关闭的环境，前缀是错的。
      const row = listed.items.find((item) => item?.sn === sn)
      businessId = asString(row?.business_id) ?? null
    }
    return {
      repo,
      branch,
      sn,
      businessId,
      url,
      webide: typeof detail?.webide === 'string' ? detail.webide : null,
      jumpUrl: typeof detail?.jumpUrl === 'string' ? detail.jumpUrl : null,
      message: started?.message ?? null,
      buildLogUrl: started?.buildLogUrl ?? null,
      state: started?.message === null || started?.message === undefined ? 'running' : 'starting',
    }
  }

  /**
   * The pipeline sn embedded in a workspace URL.
   * @param {string | null} url
   * @returns {string | null}
   */
  /**
   * The environment's `sn`, wherever the answer happened to put it.
   *
   * Two shapes come back and both must work:
   *
   *   /-/workspace/loading?branch=main&sn=cnb-x        (a fresh start)
   *   /-/workspace/vscode-web/cnb-x-001/               (reusing a running one)
   *
   * The second carries the sn only in the path, so a query-only reader returns null
   * and the caller loses the environment it just opened.
   * @param {string} url
   * @returns {string | null}
   */
  function snFromUrl(url) {
    if (typeof url !== 'string' || url === '') return null
    const fromQuery = /[?&]sn=([^&#]+)/.exec(url)
    if (fromQuery !== null) return decodeURIComponent(fromQuery[1])
    // Path forms: /workspace/vscode-web/<id>/ or /workspace/jump?pipelineId=<id>
    const fromPath = /\/workspace\/(?:vscode-web|codebuddy|jetbrains)\/([^/?#]+)/.exec(url)
    if (fromPath !== null) return stripPipelineSuffix(decodeURIComponent(fromPath[1]))
    const fromJump = /[?&]pipelineId=([^&#]+)/.exec(url)
    if (fromJump !== null) return stripPipelineSuffix(decodeURIComponent(fromJump[1]))
    return null
  }

  /**
   * `workspace/detail` wants the short sn, while URLs carry the pipeline ordinal.
   * @param {string} value
   */
  function stripPipelineSuffix(value) {
    return PIPELINE_SUFFIX.test(value) ? value.slice(0, value.lastIndexOf('-')) : value
  }

  /**
   * Which branch a repo's dev environment should start on.
   *
   * The repository object has no `default_branch`, so this asks for the branch
   * list and prefers `main`, then `master`, then whatever the service lists
   * first — the same order the console's own button resolves.
   * @param {CnbApi} cnb @param {string} repo
   * @returns {Promise<string | undefined>}
   */
  /**
   * The branch to hand `workspace/start`.
   *
   * A brand-new repository has no commits, so its branch list is empty — but CNB can
   * still start an environment for it, and `start` requires a branch regardless. Being
   * strict here blocks exactly the case a new repository represents, which is why a
   * fresh repo "could not start". So an empty list falls back to the conventional
   * name rather than refusing.
   * @param {import('./cnb-client.js').CnbApi} cnb @param {string} repo
   * @returns {Promise<string>}
   */
  async function defaultBranchOf(cnb, repo) {
    const branches = await cnb.branches(repo).catch(() => [])
    const names = branches.map((entry) => asString(entry?.name)).filter(Boolean)
    for (const preferred of ['main', 'master']) {
      if (names.includes(preferred)) return preferred
    }
    // No branch at all: an empty repository. CNB accepts any name and materializes the
    // environment from the image, so the conventional default is the best guess.
    return names[0] ?? 'main'
  }

  /**
   * Every entry point one dev environment has.
   *
   * `workspace/detail` only answers with two of them. A live environment also has a
   * CodeBuddy Web entry and a port-preview domain, and the person usually wants one
   * of those rather than the WebIDE. They are built from what is known locally:
   *
   *   WebIDE         <web>/<repo>/-/workspace/vscode-web/<sn>/
   *   CodeBuddy Web  <web>/<repo>/-/workspace/codebuddy/<sn>/
   *   跳转页          <web>/<repo>/-/workspace/jump?pipelineId=<sn>
   *   端口预览        https://<prefix>-{{port}}.<domain>   (a template, not a URL)
   *   流水线日志      <web>/<repo>/-/build/logs/<pipelineId>
   *   仓库主页        <web>/<repo>
   *
   * The port preview is the one that matters most in practice and the one that was
   * missing: a service started inside the environment is reachable only at that
   * domain with the port substituted, so it is returned as a template plus a ready
   * list of the usual ports.
   * CNB names one environment two ways, and they are not interchangeable:
   * `workspace/detail` takes the short `sn` (`cnb-lod-1k81349st`), while the WebIDE
   * and CodeBuddy paths in a URL use the pipeline id (`cnb-lod-1k81349st-001`).
   * Passing one where the other belongs answers 404, so both are carried here and
   * each link is built from the form it needs.
   * @param {{ repo: string, sn: string, pipelineId?: string, ports?: number[], proxyDomain?: string }} input
   */
  async function environmentDetail(input) {
    const repo = requireRepo(input.repo)
    const raw = asString(input.sn)
    if (raw === undefined) throw new CnbError('缺少环境 sn')
    // Callers copy the sn from a URL, which carries the pipeline suffix; the detail
    // API only knows the short form. The suffix is the console's pipeline ordinal —
    // `-001`, three digits — and nothing else: a short sn may itself end in a digit
    // (`cnb-1`), and stripping on "trailing digits" would eat that and build
    // `cnb-001`, which addresses nothing.
    const sn = PIPELINE_SUFFIX.test(raw) ? raw.slice(0, raw.lastIndexOf('-')) : raw
    // A closed environment answers 404; the links are still worth listing, so the
    // lookup is best effort.
    const detail = await client().workspaceDetail(repo, sn).catch(() => null)
    // Trailing `-NNN` is the pipeline suffix; a URL built from the short sn 404s.
    const pipelineId = asString(input.pipelineId) ?? `${sn}-001`
    const links = []
    const push = (kind, label, url, note) => {
      if (typeof url !== 'string' || url === '') return
      // The same address arrives with and without a trailing slash depending on
      // which endpoint produced it.
      const bare = (value) => value.replace(/\/+$/, '')
      if (links.some((link) => bare(link.url) === bare(url))) return
      links.push({ kind, label, url, ...(note === undefined ? {} : { note }) })
    }

    push('webide', 'WebIDE', detail?.webide ?? `${webOrigin}/${repo}/-/workspace/vscode-web/${pipelineId}/`)
    push('codebuddy', 'CodeBuddy Web', `${webOrigin}/${repo}/-/workspace/codebuddy/${pipelineId}/`)
    push('jump', '跳转页', detail?.jumpUrl ?? `${webOrigin}/${repo}/-/workspace/jump?pipelineId=${encodeURIComponent(pipelineId)}`)
    push('logs', '流水线日志', `${webOrigin}/${repo}/-/build/logs/${encodeURIComponent(pipelineId)}`)
    push('repo', '仓库主页', `${webOrigin}/${repo}`)


    /**
     * Port preview.
     *
     * The domain's prefix belongs to one environment (this host only knows it for
     * its own, from `CNB_VSCODE_PROXY_URI`), so it is attached only when the caller
     * names that environment's repo. Applying this host's prefix to another repo
     * would produce a link that looks right and answers 500.
     */
    const proxyDomain = asString(input.proxyDomain)
      ?? (repo === asString(process.env.CNB_REPO_SLUG) ? publishedProxyDomain() : undefined)
    const portTemplate = proxyDomain === undefined ? null : `https://${proxyDomain}`
    const ports = Array.isArray(input.ports) && input.ports.length > 0
      ? input.ports.map(Number).filter((port) => Number.isInteger(port) && port > 0 && port < 65536)
      : DEFAULT_PREVIEW_PORTS
    if (portTemplate !== null) {
      push('ports', '端口预览模板', portTemplate, '把 {{port}} 换成实际端口')
      for (const port of ports) {
        push('ports', `端口预览 ${port}`, portTemplate.replace('{{port}}', String(port)))
      }
    }

    /**
     * Desktop editors do have deep links after all — `workspace/detail` returns them.
     *
     * An earlier pass concluded they did not exist because the web app has no page for
     * them, which was the wrong place to look: they are URI-scheme handoffs to a local
     * client (`cursor://`, `vscode://`, `zed://`, …), plus one plain SSH string. They
     * appear only once the environment is running, which is why the schema had to be
     * read from a live one.
     */
    const clients = clientEntries(webOrigin, repo, pipelineId, detail)
    for (const entry of clients) push(entry.kind, entry.label, entry.url, entry.note)

    return { repo, sn, pipelineId, detail, links, portTemplate, clientHint: CLIENT_HINT }
  }

  /**
   * What a client actually needs in order to connect, per editor.
   *
   * CNB has no per-editor web page: the frontend build ships only `jump`,
   * `loading` and `error` under `/-/workspace/`, so a link like
   * `/-/workspace/cursor/<sn>/` does not exist — it answers 401 like every other
   * unknown path because the app is a catch-all. Emitting one would be a fabricated
   * URL that looks right and fails.
   *
   * The real mechanism is documented and different: every third-party editor
   * connects over SSH (Remote-SSH), and the image must ship `openssh-server`.
   * JetBrains adds a Gateway connection that also runs over SSH. So what is
   * returned here is the connection *coordinates*, plus the two browser entries
   * CNB genuinely serves.
   * @param {string} webOrigin @param {string} repo @param {string} pipelineId
   */
  function clientEntries(webOrigin, repo, pipelineId, detail) {
    const entries = []
    // Browser entries that exist as real pages.
    entries.push({ kind: 'webide', label: 'WebIDE（浏览器）', url: `${webOrigin}/${repo}/-/workspace/vscode-web/${pipelineId}/` })
    entries.push({ kind: 'codebuddy-web', label: 'CodeBuddy Web（浏览器）', url: `${webOrigin}/${repo}/-/workspace/codebuddy/${pipelineId}/` })

    /**
     * Each desktop editor as the URI scheme its client registers.
     *
     * Ordering is by how likely it is to be installed, so the useful ones are not
     * buried. A scheme link only opens a window when that editor is installed; the
     * panel shows the raw URL either way so it can be copied into a terminal.
     */
    const editors = [
      ['vscode', 'VS Code'],
      ['cursor', 'Cursor'],
      ['windsurf', 'Windsurf'],
      ['windsurf-next', 'Windsurf (Next)'],
      ['vscode-insiders', 'VS Code Insiders'],
      ['zed', 'Zed'],
      ['antigravity', 'Antigravity'],
      ['codebuddy', 'CodeBuddy'],
      ['codebuddycn', 'CodeBuddy (CN)'],
    ]
    for (const [key, label] of editors) {
      const url = asString(detail?.[key])
      if (url === undefined) continue
      entries.push({ kind: key, label: `${label} 打开`, url, note: '需本地已安装该编辑器' })
    }

    // The plain SSH coordinates: usable by any client, and the only form that works
    // when the editor is not installed.
    const remoteSsh = asString(detail?.remoteSsh)
    if (remoteSsh !== undefined) {
      entries.push({
        kind: 'ssh',
        label: 'Remote-SSH 连接串',
        url: `ssh ${remoteSsh}`,
        note: 'VS Code / Cursor / Windsurf / Zed 通用',
      })
      const [user, host] = remoteSsh.split('@')
      if (user !== undefined && host !== undefined) {
        entries.push({
          kind: 'ssh-config',
          label: '~/.ssh/config 片段',
          url: `Host cnb-${pipelineId}\n  HostName ${host}\n  User ${user}\n  Port 22`,
          note: `放进 config 后 \`ssh cnb-${pipelineId}\` 即可`,
        })
      }
    }

    // JetBrains is an object, not a string: it holds the Gateway connection per IDE.
    if (detail?.jetbrains !== null && typeof detail?.jetbrains === 'object') {
      for (const [key, value] of Object.entries(detail.jetbrains)) {
        const url = asString(value)
        if (url === undefined) continue
        entries.push({ kind: 'jetbrains', label: `JetBrains ${key}`, url, note: '需 Gateway 与对应 IDE' })
      }
    }
    return entries
  }

  /**
   * The SSH endpoint for one pipeline.
   *
   * CNB publishes the workspace's own SSH endpoint inside the environment; outside
   * it, only the documented fingerprint is available, so the host is taken from the
   * environment when this host is running in one and left unset otherwise rather
   * than guessed.
   * @param {string} pipelineId
   * @returns {{ user: string, host: string, port: number } | null}
   */
  function sshCoordinates(pipelineId) {
    const host = asString(process.env.CNB_WORKSPACE_SSH_HOST) ?? asString(process.env.CNB_SSH_HOST)
    if (host === undefined) return null
    return { user: pipelineId, host, port: Number(process.env.CNB_WORKSPACE_SSH_PORT ?? 22) }
  }

  /**
   * The port-preview domain this host's own environment publishes, if any.
   * @returns {string | undefined}
   */
  function publishedProxyDomain() {
    const published = asString(process.env.CNB_VSCODE_PROXY_URI)
    return published === undefined ? undefined : published.replace(/^https?:\/\//, '')
  }

  /** @param {{ sn?: string, pipelineId?: string }} input */
  async function closeEnvironment(input, cnb = client()) {
    const body = identityOfWorkspace(input)
    try {
      const result = await cnb.stopWorkspace(body)
      return { action: 'stop', via: 'workspace', ...body, result }
    } catch (error) {
      // `account-engage:rw` covers the account-wide endpoint only. The same
      // pipeline can be stopped through its repository under
      // `repo-cnb-trigger:rw`, which any token able to start an environment has.
      if (!isMissingScope(error, 'account-engage')) throw error
      // `workspace/list` is gated by the same scope, so the repo has to come from
      // the caller or from the record this deployment already holds.
      const repo = asString(input.repo) ?? asString(body.repo) ?? await repositoryOfWorkspace(body)
      if (repo === undefined) {
        throw new CnbError(
          '当前令牌不能访问账号级环境接口（缺 account-engage）。' +
            '停止环境需要同时给出仓库路径：workspaces.stop 传 repo 即可改走仓库级停止。',
        )
      }
      const sn = body.sn
      if (sn === undefined) throw new CnbError('该令牌无法用账号级接口停止环境，且未提供 sn 以改用仓库级停止')
      try {
        const result = await cnb.stopBuild(repo, sn)
        return { action: 'stop', via: 'build', repo, ...body, result }
      } catch (buildError) {
        if (buildError instanceof CnbError && buildError.errcode === 422) {
          return { action: 'stop', via: 'build', repo, ...body, alreadyStopped: true }
        }
        throw buildError
      }
    }
  }

  /**
   * Which repository owns an environment, when the caller did not say.
   * @param {{ sn?: string, pipelineId?: string }} body
   */
  async function repositoryOfWorkspace(body) {
    try {
      const list = await client().workspaces({ page: 1, pageSize: 200 })
      const wanted = body.sn ?? body.pipelineId
      const hit = list.items.find((workspace) =>
        workspace.sn === wanted || workspace.pipeline_id === wanted,
      )
      return asString(hit?.slug)
    } catch {
      return undefined
    }
  }

  /**
   * Whether a failure is this exact missing permission.
   * @param {unknown} error
   * @param {string} scope bare `group-code`
   */
  function isMissingScope(error, scope) {
    if (!(error instanceof CnbError) || error.errcode !== 10023) return false
    const missing = Array.isArray(error.missingScopes) ? error.missingScopes : []
    return missing.some((entry) => String(entry).startsWith(`${scope}:`))
  }

  /**
   * Remove a dev environment's record.
   *
   * Only the account-level endpoint exists, so this genuinely needs
   * `account-engage:rw`; there is no repo-scoped equivalent. When the token lacks
   * it, the failure explains both the alternative (stopping already works through
   * the repository) and what to do about the token.
   * @param {{ sn?: string, pipelineId?: string, repo?: string }} input
   */
  async function removeEnvironment(input) {
    const body = identityOfWorkspace(input)
    try {
      const result = await client().deleteWorkspace(body)
      return { action: 'delete', ...body, result }
    } catch (error) {
      if (!isMissingScope(error, 'account-engage')) throw error
      throw new CnbError(
        '删除环境只有账号级接口，需要 account-engage:rw；当前令牌没有这项权限。' +
          '「停止环境」可以改走仓库级流水线停止（已支持），删除则需要重新扫码拿到全权限令牌。',
        { status: error.status, errcode: error.errcode },
      )
    }
  }

  /** @param {{ sn?: string, pipelineId?: string }} input */
  function identityOfWorkspace(input) {
    const sn = asString(input.sn)
    const pipelineId = asString(input.pipelineId)
    if (sn === undefined && pipelineId === undefined) throw new CnbError('需要 sn 或 pipelineId 之一')
    return { ...(sn === undefined ? {} : { sn }), ...(pipelineId === undefined ? {} : { pipelineId }) }
  }

  // -------------------------------------------------------------------- usage

  // 输入栏只认已写入 DSH 的 CNB 云网关。仅创建仓库、采集到 URL 都不算接入。
  async function composerCredits() {
    const gateway = gatewayFromConfig()
    const slug = gateway?.repo.split('/')[0]
    if (!slug || !asString(gateway.baseURL)) return { connected: false }
    const owner = await currentAccountId()
    if (!owner) return { connected: false }
    const cnb = client()
    const groups = await cnb.myGroups()
    if (!groups.some(group => (group.path ?? group.name) === slug)) return { connected: false }
    const base = '/' + encodeURIComponent(slug) + '/-/charge/'
    const [quota, used] = await Promise.all([
      cnb.call(base + 'quota').then(r => r.body).catch(() => null),
      cnb.call(base + 'volume').then(r => r.body).catch(() => null),
    ])
    // 读取期间切换账户或移除网关，丢弃旧结果。
    if (owner !== await currentAccountId() || gatewayFromConfig()?.repo !== gateway.repo) return { connected: false }
    const milli = value => Number.isFinite(value) && value >= 0 ? value : null
    return { connected: true, slug, total: milli(quota?.credit_in_milli?.total), used: milli(used?.credit_in_milli) }
  }

  // Only reuse slow-changing dashboard metadata. Always recheck memberships
  // and read new volume counters, including on the lightweight polling path.
  let dashboardMeta = null

  /** @param {{ slug?: string, month?: string, live?: boolean }} [input] */
  async function usage(input = {}) {
    const cnb = client()
    const owner = await currentAccountId()
    const groups = await cnb.myGroups()
    const wanted = asString(input.slug)
    const targets = wanted === undefined
      ? groups.map((group) => ({ slug: group.path ?? group.name, name: group.name, role: group.access_role ?? null }))
      : [{ slug: wanted, name: wanted, role: null }]
    const month = asString(input.month)
    const dashboard = owner && !wanted && !month
    const period = month ?? currentMonth()
    const cached = dashboard && input.live === true && dashboardMeta?.owner === owner &&
      dashboardMeta.period === period && dashboardMeta.expires > Date.now() ? dashboardMeta.rows : null
    const results = await Promise.all(
      targets.map(async (target) => {
        const org = target.slug
        const previous = cached?.get(org)
        if (previous && previous.role === target.role && previous.quota && !previous.quota.error) {
          const used = await cnb.orgVolume(org, month)
          return { ...target, ...previous, used, metrics: buildMetrics({ quota: previous.quota, used }) }
        }
        const [summary, repoRows] = await Promise.all([
          cnb.orgUsage(org, month),
          cnb.repoUsage(org, 'charge_type_git', { page: 1, pageSize: 100 }).catch(() => []),
        ])
        return {
          slug: org,
          name: target.name,
          role: target.role ?? null,
          quota: summary.quota,
          used: summary.used,
          privilege: summary.privilege,
          repos: repoRows,
          metrics: buildMetrics(summary),
        }
      }),
    )
    if (owner !== await currentAccountId()) throw new CnbError('账号已切换，请重新读取用量')
    if (dashboard && !cached) {
      const rows = new Map(results.map(({ slug, role, quota, privilege, repos }) => [slug, { role, quota, privilege, repos }]))
      dashboardMeta = { owner, period, rows, expires: Date.now() + 60_000 }
    }
    return { month: period, groups: results, types: USAGE_TYPES.map(([id, label]) => ({ id, label })) }
  }

  /**
   * Join quotas and usage into display-ready rows.
   * @param {{ quota?: any, used?: any }} summary
   */
  function buildMetrics(summary) {
    const quota = summary.quota && typeof summary.quota === 'object' && !('error' in summary.quota) ? summary.quota : null
    const used = summary.used && typeof summary.used === 'object' && !('error' in summary.used) ? summary.used : null
    /** @type {Array<{ id: string, total: number | null, free: number | null, used: number | null, severity: string }>} */
    const metrics = []
    for (const [id, label] of USAGE_TYPES) {
      const key = id.replace('charge_type_', '')
      const quotaKey = `${key}_in_sec`.replace('dev_gpu_in_sec', 'dev_gpu_in_sec').replace('ci_gpu_in_sec', 'ci_gpu_in_sec')
      const byteKey = `${key}_in_byte`
      const creditKey = 'credit_in_milli'
      const isByte = key === 'git' || key === 'object'
      const isCredit = key === 'credit'
      const lookup = isCredit ? creditKey : isByte ? byteKey : quotaKey
      const total = quota?.[lookup]?.total ?? null
      const free = quota?.[lookup]?.free ?? null
      const consumed = used?.[lookup] ?? null
      const ratio = total !== null && total > 0 && consumed !== null ? consumed / total : null
      metrics.push({
        id,
        label,
        unit: isCredit ? 'credit' : isByte ? 'byte' : 'core-second',
        total,
        free,
        used: consumed,
        ratio,
        severity: ratio === null ? 'unknown' : ratio >= 0.9 ? 'critical' : ratio >= 0.75 ? 'warning' : 'ok',
      })
    }
    return metrics
  }

  // ----------------------------------------------------------------- gateway

  /**
   * Probe the repo's AI proxy and report what a gateway configuration would use.
   * @param {{ repo?: string, model?: string, prompt?: string }} [input]
   */
  async function gatewayProbe(input = {}) {
    const repo = asString(input.repo)
    const model = asString(input.model) ?? FALLBACK_MODELS[0].id
    if (repo === undefined) return { repo: null, models: FALLBACK_MODELS, reachable: false, reason: '未选择仓库' }
    // Prefer the imported pipeline token: the panel's own sign-in is usually a personal
    // token, which the gateway refuses outright. Falls back to the ambient pipeline
    // token so a fresh desktop process (no credentials service yet) still works.
    const gateway = await gatewayTokenOrAmbient()
    const probe = await (gateway === undefined ? client() : new CnbApi({ token: async () => gateway.token, api: apiOrigin, timeoutMs: requestTimeoutMs }))
      .chat(repo, {
        model,
        messages: [{ role: 'user', content: asString(input.prompt) ?? '回复 OK 两个字母即可' }],
        maxTokens: 24,
      })
      .then((result) => ({ ok: true, result }))
      .catch((error) => ({ ok: false, error: message(error) }))
    return {
      repo,
      model,
      baseURL: `${apiOrigin}/${repo}${GATEWAY_BASE_PATH}`,
      models: FALLBACK_MODELS,
      reachable: probe.ok,
      sample: probe.ok ? probe.result.text.slice(0, 200) : null,
      reasoning: probe.ok ? probe.result.reasoning.slice(0, 200) : null,
      usage: probe.ok ? probe.result.usage : null,
      reason: probe.ok ? null : probe.error,
      blocker: probe.ok ? null : classifyGatewayBlocker(probe.error),
    }
  }

  /**
   * Read and write the gateway's own pipeline token.
   *
   * Kept apart from the panel's sign-in for the reason above: the gateway accepts a
   * pipeline token only, so this credential is imported rather than minted. It lives in
   * the credentials store, and its reference is what `llm-pi-ai` resolves at call time.
   */
  async function readGatewayToken() {
    /**
     * 只读**存储的**令牌，不读环境变量。
     *
     * 这点必须守住：`adoptAmbientGatewayToken` 用「这里有没有值」判断「是否已导入」，
     * 若把 env 里的令牌也当作已存储，那个流程会认为「已有令牌，未覆盖」而拒绝写入
     * —— 实测直接让 ambient-token 那组测试失败。
     *
     * 环境兜底放在**调用方**（检验、探测）按需取，见 `gatewayTokenOrAmbient`。
     */
    const credentials = withRecords(ctx.get('credentials'))
    if (!credentials?.readRecord) return undefined
    const record = await credentials.readRecord(GATEWAY_CREDENTIAL).catch(() => undefined)
    const token = typeof record?.payload?.token === 'string' ? record.payload.token : ''
    return token === '' ? undefined : { token, savedAt: record.payload.savedAt ?? null, repo: record.payload.repo ?? null }
  }

  /**
   * 存储的令牌；没有就退回进程环境里的流水线令牌。
   *
   * 桌面端每次启动都是新进程，`credentials` 可能还没就绪 —— 只读存储的话，
   * 网关检验会一律报「没有导入令牌」，而令牌其实就在 env 里。
   * @returns {Promise<{ token: string, savedAt: string | null, repo: string | null } | undefined>}
   */
  async function gatewayTokenOrAmbient() {
    const stored = await readGatewayToken()
    if (stored !== undefined) return stored
    const ambient = ambientPipelineToken()
    return ambient === null ? undefined : { token: ambient.token, savedAt: null, repo: ambient.repo }
  }

  /** @param {string} token @param {{ repo?: string }} [meta] */
  async function writeGatewayToken(token, meta = {}) {
    const credentials = await credentialsService()
    await credentials.modifyRecord(GATEWAY_CREDENTIAL, async () => ({
      kind: 'grant',
      payload: { token, savedAt: new Date().toISOString(), repo: meta.repo ?? null },
    }))
    await credentials.set(GATEWAY_KEY_REF, token)
  }

  /**
   * Import a pipeline token for the gateway and prove it works before keeping it.
   *
   * A token is accepted only if the gateway answers with it, so a wrong type (a
   * personal token) or a token bound to another repository is rejected here with the
   * reason, instead of being stored and failing on every request later.
   * @param {{ token?: string, repo?: string, model?: string }} [input]
   */
  async function importGatewayToken(input = {}) {
    const token = asString(input.token)
    if (token === undefined) throw new CnbError('需要粘贴一个流水线令牌（环境里的 CNB_TOKEN）')
    const model = asString(input.model) ?? FALLBACK_MODELS[0].id

    // Try the named repository first, then discover one, so the person does not have
    // to know which repository a pipeline token belongs to.
    const probeApi = new CnbApi({ token: async () => token, api: apiOrigin, timeoutMs: requestTimeoutMs, web: webOrigin })
    const named = asString(input.repo)
    const candidates = named !== undefined
      ? [named]
      : (await probeApi.myRepos({ pageSize: 40 })).items.map((item) => asString(item.path)).filter(Boolean)

    const tried = []
    for (const repo of candidates) {
      try {
        await probeApi.chat(repo, { model, messages: [{ role: 'user', content: 'ok' }], maxTokens: 8 })
        await writeGatewayToken(token, { repo })
        // A credential alone does not make the model selectable; the provider has to
        // exist too. Report what happened instead of leaving the caller to guess.
        const provider = await wireProviderIfMissing({ repo })
        return { stored: true, repo, model, reason: null, tried, provider }
      } catch (error) {
        tried.push({ repo, error: message(error) })
      }
    }
    const blocker = classifyGatewayBlocker(tried[0]?.error)
    throw new CnbError(
      `这个令牌不能用于 AI 网关：${blocker?.label ?? '未知原因'}。${blocker?.fix ?? ''}`,
      { body: { tried } },
    )
  }

  /**
   * Pick a repository the gateway will answer for, without asking.
   *
   * The gateway accepts only a pipeline token, and a pipeline token answers for one
   * repository — the one whose environment minted it. So the useful question is not
   * "which repository should I choose" but "which repository does this credential
   * work for". This probes until one answers and returns it, which is what the panel
   * needs to configure itself with no decision from the person.
   *
   * When nothing answers it reports why, per category, because the three causes need
   * three different replies: a personal token never works, a pipeline token bound
   * elsewhere needs that other environment, and a repository without AI has no route.
   * @param {{ repos?: string[], model?: string, limit?: number, preferred?: string }} [input]
   */
  async function autopickGateway(input = {}) {
    const model = asString(input.model) ?? FALLBACK_MODELS[0].id
    const preferred = asString(input.preferred)

    let repos = Array.isArray(input.repos) && input.repos.length > 0
      ? input.repos.map((repo) => asString(repo)).filter(Boolean)
      : []
    if (repos.length === 0) {
      // Enumerate with the credential that can actually reach the gateway when one has
      // been imported: the panel's sign-in token often cannot even read repos.
      const gateway = await readGatewayToken()
      const lister = gateway === undefined
        ? client()
        : new CnbApi({ token: async () => gateway.token, api: apiOrigin, timeoutMs: requestTimeoutMs })
      const listed = await lister.myRepos({ pageSize: asNumber(input.limit, 40) })
      repos = listed.items.map((item) => asString(item.path)).filter(Boolean)
    }
    // A previously working repository is tried first, so the choice is stable across
    // runs rather than following list order.
    if (preferred !== undefined && repos.includes(preferred)) {
      repos = [preferred, ...repos.filter((repo) => repo !== preferred)]
    }

    const seen = []
    for (const repo of repos) {
      const probe = await gatewayProbe({ repo, model, prompt: 'ok' })
      seen.push({ repo, reachable: probe.reachable === true, kind: probe.blocker?.kind ?? null })
      if (probe.reachable === true) {
        return { found: true, repo, model, baseURL: probe.baseURL, checked: seen.length, considered: seen, reason: null, fix: null }
      }
    }

    // Nothing worked. Summarise by cause instead of listing the same sentence per row.
    const counts = {}
    for (const entry of seen) {
      const kind = entry.kind ?? 'other'
      counts[kind] = (counts[kind] ?? 0) + 1
    }
    const dominant = Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'other'
    const advice = {
      'personal-token': {
        reason: '当前凭证是个人访问令牌，AI 网关只接受流水线令牌',
        fix: '在任意一个仓库启动一次云环境，用环境里的 CNB_TOKEN 作为网关凭证。',
      },
      'wrong-repo': {
        reason: '当前流水线令牌与这些仓库都不匹配',
        fix: '流水线令牌只对签发它的仓库有效；用它自己所在的仓库，或到目标仓库的环境里取得新令牌。',
      },
      'no-ai': {
        reason: '这些仓库都没有开通 AI 网关',
        fix: '在已开通 AI 的仓库里使用，或先在仓库设置中开通。',
      },
      unauthorized: { reason: '令牌无效或已过期', fix: '重新扫码登录，或粘贴一个可用的令牌。' },
      other: { reason: '没有一个仓库的网关能应答', fix: '展开下方逐项结果查看原始错误。' },
    }[dominant]
    return {
      found: false,
      repo: null,
      model,
      baseURL: null,
      checked: seen.length,
      considered: seen,
      counts,
      reason: advice.reason,
      fix: advice.fix,
    }
  }

  /**
   * Which repositories the gateway will actually answer for, right now.
   *
   * The gateway refuses a personal access token outright, and a pipeline token only
   * works for the repository whose environment minted it. So "configure all my repos"
   * is not a thing to attempt blindly: it writes base URLs that answer 403 forever.
   * This probes a set and returns only the ones that answered, each with the reason
   * the others did not, so the panel can offer what works and explain the rest.
   * @param {{ repos?: string[], model?: string, limit?: number }} [input]
   */
  async function gatewaySurvey(input = {}) {
    const model = asString(input.model) ?? FALLBACK_MODELS[0].id
    let repos = Array.isArray(input.repos) ? input.repos.filter((repo) => asString(repo) !== undefined) : []
    if (repos.length === 0) {
      // Default to the account's own repositories, which is what the panel shows.
      const listed = await client().myRepos({ pageSize: asNumber(input.limit, 30) })
      repos = listed.items.map((item) => asString(item.path)).filter(Boolean)
    }
    const limit = asNumber(input.limit, 30)
    const targets = repos.slice(0, limit)

    const results = []
    for (const repo of targets) {
      const probe = await gatewayProbe({ repo, model, prompt: 'ok' })
      results.push({
        repo,
        reachable: probe.reachable === true,
        baseURL: probe.baseURL,
        reason: probe.reason,
        blocker: probe.blocker ?? null,
      })
    }
    const usable = results.filter((entry) => entry.reachable)
    return {
      model,
      checked: results.length,
      usable: usable.map((entry) => entry.repo),
      // Grouped so the panel can say "3 need a pipeline token, 1 has no AI" rather
      // than repeating the same sentence per row.
      blocked: results
        .filter((entry) => !entry.reachable)
        .map((entry) => ({ repo: entry.repo, kind: entry.blocker?.kind ?? 'other', label: entry.blocker?.label ?? '未知原因', fix: entry.blocker?.fix ?? null, reason: entry.reason })),
      results,
    }
  }

  /**
   * Why the gateway refused, in terms a person can act on.
   *
   * Three failures look alike in a status code but need different replies:
   *
   *   `[NO_RIGHT] OpenAPI only` — a personal access token was sent. The gateway
   *        accepts environment/pipeline tokens only, whatever scopes the PAT has, so
   *        no amount of re-granting fixes it.
   *   `SLUG_ID_NOT_MATCH` — the token belongs to a different repository. Each
   *        pipeline token is bound to the repository whose environment minted it.
   *   404 — the repository has no AI capability at all.
   * @param {string | null} reason
   * @returns {{ kind: string, label: string, fix: string } | null}
   */
  function classifyGatewayBlocker(reason) {
    const text = String(reason ?? '')
    if (/NO_RIGHT|OpenAPI only/i.test(text)) {
      return {
        kind: 'personal-token',
        label: '个人令牌不被网关接受',
        fix: 'AI 网关只认环境/流水线令牌。在这个仓库启动一次云环境，用它注入的 CNB_TOKEN。',
      }
    }
    if (/SLUG_ID_NOT_MATCH/i.test(text)) {
      return {
        kind: 'wrong-repo',
        label: '令牌属于别的仓库',
        fix: '流水线令牌与签发它的仓库绑定。要用这个仓库的令牌，需在该仓库的环境里取得。',
      }
    }
    if (/\b404\b|Resource not found/i.test(text)) {
      return {
        kind: 'no-ai',
        label: '该仓库没有 AI 能力',
        fix: '这个仓库未开通 AI 网关，配置了也不会通。',
      }
    }
    if (/401|not logged in/i.test(text)) {
      return { kind: 'unauthorized', label: '令牌无效', fix: '重新扫码登录，或粘贴一个可用的令牌。' }
    }
    return { kind: 'other', label: '未知原因', fix: '查看上面的原始错误。' }
  }

  /**
   * Write (or refresh) the provider route in `llm-pi-ai` and make it the default
   * model selection when asked. Both writes go through the normal config editor,
   * so the profile patch stays the single source of truth.
   *
   * A deployment can boot with a `--patch` overlay or a home patch that already
   * owns these rows; the editor refuses to write beneath one. That is not a
   * failure of this plugin, so it answers with the exact snippet to paste
   * instead of a bare error.
   * @param {{ repo?: string, route?: string, model?: string, makeDefault?: boolean }} [input]
   */
  /**
   * The pipeline token CNB injected into this process, if there is one.
   *
   * A CNB workspace injects `CNB_TOKEN` into the container, so every process it starts —
   * this one included — inherits it. That value is a pipeline token, which is exactly
   * what the gateway accepts, so it can be adopted without asking the user for anything.
   *
   * The variable is read from this process rather than from a shell, because a
   * separately spawned shell does not inherit it; `/proc/self/environ` is also consulted
   * so a supervisor that scrubs the environment after boot does not hide it.
   * @returns {{ token: string, repo: string | null, source: string } | null}
   */
  function ambientPipelineToken() {
    // A workspace injects CNB_TOKEN itself. A secret repository imported through
    // `.cnb.yml` imports lands under whatever name the secret file uses, so the two
    // names this plugin documents are checked as well — that is what lets a repository
    // be configured once and simply work afterwards.
    const fromEnv = asString(process.env.CNB_TOKEN)
      ?? asString(process.env.CNB_API_TOKEN)
      ?? asString(process.env.CNB_GATEWAY_TOKEN)
    if (fromEnv !== undefined) {
      const source = process.env.CNB_TOKEN !== undefined
        ? 'environment'
        : process.env.CNB_API_TOKEN !== undefined ? 'CNB_API_TOKEN' : 'imported secret'
      return { token: fromEnv, repo: asString(process.env.CNB_REPO_SLUG) ?? null, source }
    }
    // A supervisor may start this process with the variable set and then replace its
    // environment; the original is still in the kernel's copy.
    try {
      const raw = readFileSync('/proc/self/environ', 'utf8')
      const entry = raw.split('\0').find((pair) => pair.startsWith('CNB_TOKEN='))
      if (entry !== undefined) {
        const token = entry.slice('CNB_TOKEN='.length)
        if (token !== '') {
          const repoEntry = raw.split('\0').find((pair) => pair.startsWith('CNB_REPO_SLUG='))
          return { token, repo: repoEntry === undefined ? null : repoEntry.slice('CNB_REPO_SLUG='.length), source: '/proc/self/environ' }
        }
      }
    } catch {
      // No procfs, or no permission: fall through.
    }
    return null
  }

  /**
   * Register the gateway provider when the credential exists but the provider does not.
   *
   * Storing a gateway token makes the credential available; it does not make the model
   * appear. Without a provider in `llm-pi-ai`, DSH's config has no gateway at all, which
   * reads as "the token was imported but nothing shows up".
   *
   * A higher-priority layer may own `llm-pi-ai` (a deployment booting with `--patch`),
   * and that is reported rather than treated as a failure: it means someone already
   * decided how the provider is configured.
   * @param {{ repo: string | null }} input
   */
  async function wireProviderIfMissing(input) {
    if (input.repo === null) return { written: false, reason: '不知道这个令牌属于哪个仓库' }
    const editor = ctx.get('configEditor')
    if (!editor) return { written: false, reason: '当前 profile 没有 configEditor' }
    const entries = editor.entries()
    const piEntry = entries.find((entry) => entry.options.id === 'llm-pi-ai')
      ?? entries.find((entry) => entry.options.name === '@deepseek-ai/dsh-llm-pi-ai')
    if (!piEntry) return { written: false, reason: 'profile 未挂载 @deepseek-ai/dsh-llm-pi-ai' }
    const existing = piEntry.options?.config?.providers
    if (existing !== null && typeof existing === 'object' && existing[DEFAULT_PROVIDER_ROUTE] !== undefined) {
      return { written: false, reason: 'provider 已存在' }
    }
    try {
      const storedSettings = (await readModelImportSettingsSafe().catch(() => ({ settings: null }))).settings
      const gatewayModels = gatewayImportModels(storedSettings)
      await editor.edit(piEntry, (current) => {
        const providers = current.providers && typeof current.providers === 'object' ? current.providers : {}
        return {
          ...current,
          providers: { ...providers, [DEFAULT_PROVIDER_ROUTE]: gatewayProviderProfile({ repo: input.repo, model: gatewayModels[0]?.id ?? FALLBACK_MODELS[0].id, models: gatewayModels }) },
        }
      })
      return { written: true, route: DEFAULT_PROVIDER_ROUTE, repo: input.repo }
    } catch (error) {
      if (isOverlayRefusal(error)) {
        return { written: false, overridden: true, reason: 'llm-pi-ai 由更高优先级的 --patch 层接管，插件不写入' }
      }
      return { written: false, reason: message(error) }
    }
  }

  /**
   * Adopt the injected pipeline token as the gateway credential, if it works.
   *
   * Only a token the gateway actually accepts is stored, so a workspace whose injected
   * value is a personal token is left alone rather than producing a provider that fails
   * on every call. The check is skipped when a gateway credential already exists, since
   * replacing a working one on every boot would be surprising.
   * @param {{ force?: boolean }} [input]
   */
  async function adoptAmbientGatewayToken(input = {}) {
    const ambient = ambientPipelineToken()
    if (ambient === null) {
      // Outside a workspace there is still something useful to do: if a token is already
      // stored, make sure the provider exists. Storing a credential is only half of it —
      // without a provider the model never appears in the selector.
      const existing = await readGatewayToken()
      if (existing !== undefined) {
        const wired = await wireProviderIfMissing({ repo: existing.repo })
        return { adopted: false, reason: '这个进程不在 CNB 云环境里，没有可继承的 CNB_TOKEN', provider: wired }
      }
      return { adopted: false, reason: '这个进程不在 CNB 云环境里，没有可继承的 CNB_TOKEN' }
    }
    if (input.force !== true) {
      const existing = await readGatewayToken()
      if (existing !== undefined) {
        // Same reasoning: a stored token with no provider is a half-configured state.
        const wired = await wireProviderIfMissing({ repo: existing.repo })
        return { adopted: false, reason: '已有网关令牌，未覆盖', repo: existing.repo, provider: wired }
      }
    }
    const model = FALLBACK_MODELS[0].id
    const probeApi = new CnbApi({ token: async () => ambient.token, api: apiOrigin, timeoutMs: requestTimeoutMs })
    /**
     * Which repository's gateway this token can open.
     *
     * The token belongs to the repository whose environment minted it, which is not
     * necessarily the one being run. A secret repository can inject a token into a
     * *different* repository's workspace — that is the whole point of importing it — and
     * the gateway there answers `SLUG_ID_NOT_MATCH` for the host repository. So the
     * candidate list starts with the host (the common case, one probe) and then walks the
     * repositories this token can see until one answers.
     */
    const ordered = []
    if (ambient.repo !== null) ordered.push(ambient.repo)
    const listed = await probeApi.myRepos({ pageSize: 40 }).catch(() => ({ items: [] }))
    for (const item of listed.items ?? []) {
      const repo = asString(item.path)
      if (repo !== undefined && !ordered.includes(repo)) ordered.push(repo)
    }

    const failures = []
    for (const repo of ordered) {
      try {
        await probeApi.chat(repo, { model, messages: [{ role: 'user', content: 'ok' }], maxTokens: 8 })
        await writeGatewayToken(ambient.token, { repo })
        const provider = await wireProviderIfMissing({ repo })
        return {
          adopted: true,
          repo,
          // Say when the token came from somewhere other than this workspace: that is
          // why the provider points at a different repository than the one being run.
          foreign: ambient.repo !== null && repo !== ambient.repo,
          source: ambient.source,
          reason: null,
          provider,
        }
      } catch (error) {
        failures.push({ repo, error: message(error) })
        // A refusal for one repository says nothing about the next: keep looking.
        continue
      }
    }
    const last = failures[failures.length - 1]
    return {
      adopted: false,
      reason: ordered.length === 0 ? '注入的令牌没有可用的仓库' : '这个令牌对能看见的仓库都调不通网关',
      blocker: last === undefined ? null : classifyGatewayBlocker(last.error),
      tried: failures.slice(0, 5),
    }
  }

  /**
   * What a first-time user must do to get a gateway token, in the fewest steps.
   *
   * The gateway accepts only a pipeline token, and a pipeline token is injected into a
   * running environment as `CNB_TOKEN`. A personal access token cannot read that value
   * and cannot call the gateway either — verified on both AI paths — so it cannot be
   * fetched on the user's behalf. What can be removed is the guesswork: this starts an
   * environment on a repository the account owns and returns the exact place to read the
   * value from.
   *
   * @param {{ repo?: string, branch?: string }} [input]
   */
  async function gatewayTokenGuide(input = {}) {
    // No repository named: start one on whatever the account can use, since the point is
    // to reach a terminal, not to pick a particular project.
    let repo = asString(input.repo)
    let started
    if (repo !== undefined) {
      started = await openEnvironment({ repo, branch: asString(input.branch) })
    } else {
      // Walk the account's repositories until one actually starts. A repository can be
      // listed and still answer 404 here — the credential is a pipeline token, so it only
      // sees the repositories it belongs to — and failing on the first one would tell a
      // first-time user nothing they could act on.
      const listed = await client().myRepos({ pageSize: 20 })
      const candidates = listed.items.map((item) => asString(item.path)).filter(Boolean)
      if (candidates.length === 0) throw new CnbError('这个账号没有可用仓库，无法启动环境来取得网关令牌')
      const failures = []
      for (const candidate of candidates) {
        try {
          started = await openEnvironment({ repo: candidate, branch: asString(input.branch) })
          repo = candidate
          break
        } catch (error) {
          failures.push({ repo: candidate, error: message(error) })
        }
      }
      if (started === undefined) {
        throw new CnbError(
          `这些仓库都启动不了环境：${failures.slice(0, 3).map((f) => f.repo).join('、')}。` +
            '当前凭证可能只属于某个特定仓库，请显式指定一个。',
          { body: { failures } },
        )
      }
    }
    return {
      repo: started.repo,
      branch: started.branch,
      sn: started.sn,
      webide: started.webide,
      // The environment's terminal is where `echo $CNB_TOKEN` runs; the WebIDE link is
      // the shortest way there, and `地址` lists the alternatives.
      webideUrl: started.webide,
      steps: [
        `打开 ${started.repo} 的 WebIDE（环境 ${started.sn ?? '启动中'}）`,
        '在它的终端里执行：echo $CNB_TOKEN',
        '把输出粘到上面的「导入网关令牌」',
      ],
      note: '网关只接受流水线令牌；个人访问令牌无法调用网关，与权限大小无关。',
    }
  }

  /**
   * Whether a higher-priority layer already owns the gateway configuration.
   *
   * The profile boots with `--patch <file>` here, and that file defines both
   * `llm-pi-ai` and `agent-default-model`. Writing them through configEditor is refused
   * by design — the write would sit below the overlay and change nothing — so the panel
   * must not present it as a task to complete. When an existing setup answers, the useful
   * advice is to leave it alone.
   * @returns {{ key: string, value: string }[]}
   */
  /**
   * Harness home，两种约定都要认。
   *
   * `DSH_HOME` 指向的就是 `.dsh` 目录本身（本部署设成 `/root/.dsh`），而 `HOME`
   * 指向用户主目录（`/root`）。早先两处都按 `${home}/.dsh/...` 拼，于是在设了
   * `DSH_HOME` 的部署上得到 `/root/.dsh/.dsh/...` —— 一个不存在的路径，
   * 而它只体现为「patch 层不存在」这种听起来无害的提示。
   * @returns {string | undefined}
   */
  /**
   * 取 credentials 服务，**等服务就绪**而不是同步取一次就放弃。
   *
   * 桌面端每次启动都是新进程，插件 `apply()` 跑的时候 credentials 可能还没挂载。
   * 同步 `ctx.get('credentials')` 会拿到 undefined，于是用户看到「当前 profile 没有
   * credentials 服务」—— 而那个服务马上就绪了，只是我们来早了一步。
   *
   * 这里的做法：先同步取（web 下直接就绪，零成本），取不到就等到 `ctx.inject`
   * 的回调被调用为止，最多等 `timeoutMs`。超时才真的报错。
   *
   * @param {{ timeoutMs?: number }} [options]
   * @returns {Promise<any>}
   */
  function credentialsService(options = {}) {
    const ready = ctx.get('credentials')
    if (ready) return Promise.resolve(withRecords(ready))
    const timeoutMs = options.timeoutMs ?? 10_000
    return new Promise((resolve, reject) => {
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        reject(new CnbError('credentials 服务在预期时间内未就绪（桌面端首次启动可能需要更久）'))
      }, timeoutMs)
      try {
        // inject 的回调在服务可用时触发一次；host 就是带该服务的上下文。
        ctx.inject(['credentials'], (host) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          resolve(withRecords(host.credentials))
        })
      } catch (error) {
        if (settled) return
        settled = true
        clearTimeout(timer)
        reject(error instanceof Error ? error : new CnbError(String(error)))
      }
    })
  }

  /**
   * DSH 的 home 目录。
   *
   * **不能用 `process.env.HOME`**：Windows 没有这个变量（它用 USERPROFILE），
   * 桌面端跑在 Windows 上时这里会返回 undefined，所有读写配置的路径就全断了。
   * `os.homedir()` 三个平台都对，这是唯一正确的取法。
   *
   * `DSH_HOME` 仍然优先：桌面端和测试都靠它指定隔离目录。
   */
  function harnessHome() {
    const explicit = asString(process.env.DSH_HOME)
    if (explicit !== undefined) return explicit
    try {
      const home = homedir()
      return home === '' ? undefined : joinPath(home, '.dsh')
    } catch {
      // 极端情况下 os 拿不到 home（容器里没 passwd 项），就当没有。
      return undefined
    }
  }

  /**
   * 读出 `--patch` overlay 里定义的 provider。
   *
   * 为什么需要它：patch 层对 `config` 是整体赋值，所以 profile patch 一旦定义了
   * `llm-pi-ai.providers`，overlay 那棵 providers 树就被替换 —— 不把 overlay 已有
   * 的路由一起带过去，用户就会看到「装了插件，我原来的供应商不见了」。
   *
   * 解析很窄：只找 `- id: llm-pi-ai` 之后的 `providers:` 段，读它下面一级的键。
   * 不引入 YAML 库 —— 这段格式是我们自己和部署脚本写的，键名就是路由名。
   * 读不懂就返回空表：宁可少带，也不要把半截结构写进配置。
   *
   * @returns {Map<string, Record<string, any>>} 路由名 → 画像（字段已归一）
   */
  function readOverlayProviders() {
    for (const layer of overridingLayers()) {
      if (layer.key !== '--patch') continue
      let text
      try {
        text = readFileSync(layer.value, 'utf8')
      } catch {
        continue
      }
      const found = readOverlayProvidersFromText(text)
      if (found.size > 0) return found
    }
    return new Map()
  }

  /**
   * 从一段 patch YAML 文本里读出 `- id: llm-pi-ai` 下面的 providers。
   *
   * 为什么需要它：patch 层对 `config` 是整体赋值，所以**只要 overlay 定义了
   * `llm-pi-ai`，profile patch 里再写同样的条目就完全无效**。想加一个路由，必须
   * 写进 overlay 本身 —— 那就要先把它原本的 provider 读出来，一并写回去。
   *
   * 解析很窄，只认这个形状：顶层 `- id: llm-pi-ai` → `providers:` → 一级键。
   * 不引入 YAML 库（一个文件不值得给 profile 加依赖）；读不懂就返回空表 ——
   * 宁可少带，也不要把半截结构写回去。
   *
   * @param {string} text
   * @returns {Map<string, Record<string, any>>}
   */
  function readOverlayProvidersFromText(text) {
    const found = new Map()
    const lines = String(text ?? '').split('\n')
    const start = lines.findIndex((line) => line.trim() === '- id: llm-pi-ai')
    if (start < 0) return found
    let providersIndent = -1
    let name = null
    let current = null
    const flush = () => {
      if (name !== null && current !== null) found.set(name, current)
      name = null
      current = null
    }
    for (let index = start + 1; index < lines.length; index += 1) {
      const line = lines[index]
      if (line.trim() === '') continue
      const indent = line.length - line.trimStart().length
      if (indent === 0 && /^-\s/.test(line.trim())) {
        flush()
        providersIndent = -1
        break
      }
      if (line.trim() === 'providers:') {
        providersIndent = indent
        continue
      }
      if (providersIndent < 0) continue
      if (indent <= providersIndent) {
        flush()
        providersIndent = -1
        continue
      }
      const routeMatch = indent === providersIndent + 2 ? /^([A-Za-z0-9_-]+):\s*$/.exec(line.trim()) : null
      if (routeMatch !== null) {
        flush()
        name = routeMatch[1]
        current = { models: [], compat: {} }
        continue
      }
      if (current === null) continue
      const offset = indent - providersIndent
      // provider 的直接字段在 +4。
      if (offset === 4) {
        const field = /^([A-Za-z][A-Za-z0-9]*):\s*(.*)$/.exec(line.trim())
        if (field === null) continue
        if (field[1] === 'models' || field[1] === 'compat') continue
        if (field[2].trim() !== '') current[field[1]] = parseScalar(field[2].trim())
        continue
      }
      // models 条目：+6 是 `- id:`，+8 是它的字段，+10 是字段里的嵌套块。
      if (offset >= 6) {
        const itemStart = /^-\s+([A-Za-z][A-Za-z0-9]*):\s*(.*)$/.exec(line.trim())
        if (offset === 6 && itemStart !== null) {
          current.models ??= []
          const item = { [itemStart[1]]: parseScalar(itemStart[2].trim()) }
          current.models.push(item)
          continue
        }
        const last = current.models?.[current.models.length - 1]
        if (last === undefined) continue
        const field = /^([A-Za-z][A-Za-z0-9]*):\s*(.*)$/.exec(line.trim())
        if (field === null) continue
        if (offset === 8) {
          if (field[2].trim() !== '') last[field[1]] = parseScalar(field[2].trim())
          continue
        }
        if (offset >= 10 && last.reasoningEfforts !== undefined) {
          const value = parseScalar(field[2].trim())
          last.reasoningEfforts[field[1]] = value === '' ? null : value
        } else if (offset >= 10) {
          (last.reasoningEfforts ??= {})[field[1]] = parseScalar(field[2].trim()) || null
        }
      }
    }
    flush()
    return found
  }



  /**
   * 把 `models:` 与 `compat:` 的嵌套块读进已找到的 provider 画像。
   * @param {string} text @param {number} start 本条目起始行
   * @param {Map<string, Record<string, any>>} found
   */
  function hydrateProviderBlocks(text, start, found) {
    const lines = text.split('\n')
    let providersIndent = -1
    let name = null
    let block = null
    let blockIndent = -1
    let item = null
    const flushItem = () => {
      if (name === null || block !== 'models' || item === null) return
      const profile = found.get(name)
      if (profile !== undefined) (profile.models ??= []).push(item)
      item = null
    }
    for (let index = start + 1; index < lines.length; index += 1) {
      const line = lines[index]
      if (line.trim() === '') continue
      const indent = line.length - line.trimStart().length
      if (indent === 0 && /^-\s/.test(line.trim())) break
      if (line.trim() === 'providers:') {
        providersIndent = indent
        continue
      }
      if (providersIndent < 0) continue
      if (indent <= providersIndent) break
      const routeMatch = indent === providersIndent + 2 ? /^([A-Za-z0-9_-]+):\s*$/.exec(line.trim()) : null
      if (routeMatch !== null) {
        flushItem()
        name = routeMatch[1]
        block = null
        blockIndent = -1
        const profile = found.get(name)
        if (profile !== undefined) {
          profile.models = []
          profile.compat = {}
        }
        continue
      }
      if (name === null) continue
      const profile = found.get(name)
      if (profile === undefined) continue
      if (indent === providersIndent + 4 && line.trim() === 'models:') {
        block = 'models'
        blockIndent = indent
        continue
      }
      if (indent === providersIndent + 4 && line.trim() === 'compat:') {
        block = 'compat'
        blockIndent = indent
        continue
      }
      if (indent === providersIndent + 4) {
        flushItem()
        block = null
        blockIndent = -1
        continue
      }
      if (block === null || indent <= blockIndent) continue
      if (block === 'models') {
        const itemStart = /^-\s+([A-Za-z][A-Za-z0-9]*):\s*(.*)$/.exec(line.trim())
        if (indent === blockIndent + 2 && itemStart !== null) {
          flushItem()
          item = {}
          item[itemStart[1]] = parseScalar(itemStart[2].trim())
          continue
        }
        if (item === null) continue
        // 条目内可能有嵌套块（`reasoningEfforts:`），比字段再深一级。
        if (indent === blockIndent + 4) {
          const nested = /^([A-Za-z][A-Za-z0-9]*):\s*(.*)$/.exec(line.trim())
          if (nested !== null && nested[2].trim() !== '') item[nested[1]] = parseScalar(nested[2].trim())
          continue
        }
        if (indent > blockIndent + 4) {
          const effort = /^([A-Za-z][A-Za-z0-9]*):\s*(.*)$/.exec(line.trim())
          if (effort !== null) {
            const efforts = (item.reasoningEfforts ??= {})
            // `off:` 没有值 —— pi-ai 用 null 表达「不发这个档位」。
            const value = parseScalar(effort[2].trim())
            efforts[effort[1]] = value === '' ? null : value
          }
          continue
        }
        const field = /^([A-Za-z][A-Za-z0-9]*):\s*(.*)$/.exec(line.trim())
        if (field !== null && field[2].trim() !== '') item[field[1]] = parseScalar(field[2].trim())
        continue
      }
      // compat：只收标量，够用。
      const field = /^([A-Za-z][A-Za-z0-9]*):\s*(.*)$/.exec(line.trim())
      if (field !== null && field[2].trim() !== '' && profile.compat !== undefined) {
        profile.compat[field[1]] = parseScalar(field[2].trim())
      }
    }
    flushItem()
  }

  /**
   * 把 YAML 标量读回 JS 值：引号串、数字、布尔、null。
   * @param {string} raw
   */
  function parseScalar(raw) {
    if (raw === '') return ''
    if (raw === 'null' || raw === '~') return null
    if (raw === 'true') return true
    if (raw === 'false') return false
    if (/^-?\d+$/.test(raw)) return Number(raw)
    if (/^-?\d*\.\d+$/.test(raw)) return Number(raw)
    const quoted = /^"(.*)"$/.exec(raw) ?? /^'(.*)'$/.exec(raw)
    if (quoted !== null) return quoted[1]
    return raw
  }

  function overridingLayers() {
    const layers = []
    const argv = Array.isArray(process.argv) ? process.argv : []
    const at = argv.indexOf('--patch')
    if (at >= 0 && typeof argv[at + 1] === 'string') layers.push({ key: '--patch', value: argv[at + 1] })
    for (const arg of argv) {
      if (arg.startsWith('--patch=')) layers.push({ key: '--patch', value: arg.slice(8) })
    }
    const home = harnessHome()
    if (home !== undefined) {
      const candidate = joinPath(home, 'cordis.patch.yml')
      if (existsSync(candidate)) layers.push({ key: 'home patch', value: candidate })
    }
    return layers
  }

  async function configureGateway(input = {}) {
    const model = asString(input.model) ?? FALLBACK_MODELS[0].id
    if (!isImportableModel(model)) throw new CnbError('该模型已移除，请重新选择模型')
    let repo = asString(input.repo)
    // No repository named: discover one that answers, rather than refusing. This is the
    // path the panel takes, since the useful question is "which repository does this
    // credential work for" and only a probe can answer it.
    let discovered = null
    if (repo === undefined) {
      discovered = await autopickGateway({ model: asString(input.model), limit: input.limit })
      if (discovered.found !== true) {
        throw new CnbError(`${discovered.reason}。${discovered.fix}`, { body: { considered: discovered.considered } })
      }
      repo = discovered.repo
    }
    // 路由名必须满足 pi-ai 的 provider id 规则，否则它会被静默跳过（见 normalizeProviderRoute）。
    const route = normalizeProviderRoute(input.route).route
    // Refuse to write a base URL that cannot work. The gateway rejects a personal
    // token outright and a pipeline token only answers for its own repository, so a
    // silently-written provider would fail on every request with no hint why.
    if (input.skipProbe !== true && discovered === null) {
      const probe = await gatewayProbe({ repo, model })
      if (probe.reachable !== true) {
        const blocker = probe.blocker ?? { label: '网关不可用', fix: '查看原始错误。' }
        throw new CnbError(
          `无法为 ${repo} 配置网关：${blocker.label}。${blocker.fix}`,
          { body: { repo, reason: probe.reason, blocker } },
        )
      }
    }

    const editor = ctx.get('configEditor')
    if (!editor) throw new CnbError('当前 profile 没有 configEditor，无法写入模型配置')

    const entries = editor.entries()
    const piEntry = entries.find((entry) => entry.options.id === 'llm-pi-ai')
      ?? entries.find((entry) => entry.options.name === '@deepseek-ai/dsh-llm-pi-ai')
    if (!piEntry) throw new CnbError('profile 未挂载 @deepseek-ai/dsh-llm-pi-ai，无法登记网关')

    const storedSettings = (await readModelImportSettingsSafe().catch(() => ({ settings: null }))).settings
    const gatewayModels = gatewayImportModels(storedSettings)
    const chosenModel = gatewayModels.some((item) => item.id === model) ? model : (gatewayModels[0]?.id ?? model)
    const profile = gatewayProviderProfile({ repo, model: chosenModel, models: gatewayModels })
    const base = {
      route,
      baseURL: profile.baseURL,
      api: profile.api,
      model: chosenModel,
      models: profile.models.map((entry) => entry.id),
      credentialRef: profile.apiKeyEnv,
      tokenStored: (await readRecord()) !== undefined,
      defaultModel: null,
    }

    const overlaid = []
    let providerWritten = false
    try {
      await editor.edit(piEntry, (current) => {
        const providers = current.providers && typeof current.providers === 'object' ? current.providers : {}
        return { ...current, providers: { ...providers, [route]: profile } }
      })
      providerWritten = true
    } catch (error) {
      if (!isOverlayRefusal(error)) throw error
      overlaid.push('llm-pi-ai')
    }

    let defaultModel = null
    if (input.makeDefault === true) {
      const defaultEntry = entries.find((entry) => entry.options.id === 'agent-default-model')
      if (defaultEntry) {
        try {
          await editor.edit(defaultEntry, (current) => ({ ...current, ...modelSelection(route, chosenModel) }))
          defaultModel = { provider: route, model: chosenModel }
        } catch (error) {
          if (!isOverlayRefusal(error)) throw error
          overlaid.push('agent-default-model')
        }
      }
    }

    const chosen = discovered === null ? null : { repo: discovered.repo, checked: discovered.checked }
    if (overlaid.length === 0) return { ...base, defaultModel, written: true, overlay: null, discovered: chosen }
    return {
      ...base,
      defaultModel,
      written: providerWritten,
      discovered: chosen,
      overlay: {
        rows: overlaid,
        // Exactly what an operator pastes into the overlay file that owns these rows.
        snippet: overlaySnippet({ route, profile, makeDefault: input.makeDefault === true, model: chosenModel }),
        hint: `${overlaid.join('、')} 由 home patch 或命令行 --patch 覆盖，configEditor 不会写在更高优先级层之下；把下面的片段并入那份 overlay 即可生效。`,
      },
    }
  }

  function modelSelection(provider, model) {
    return { provider, model, ...(highestEffort(model) ? { reasoningEffort: 'max' } : {}) }
  }

  /** @param {unknown} error */
  function isOverlayRefusal(error) {
    const text = message(error)
    return text.includes('overridden by a home patch') || text.includes('command-line overlay')
  }

  /**
   * The YAML an overlay file needs for this gateway route.
   * @param {{ route: string, profile: object, makeDefault: boolean, model: string }} input
   */
  function overlaySnippet(input) {
    const models = input.profile.models
      .map((model) => [
        `          - id: "${model.id}"`,
        `            name: "${model.name}"`,
        `            contextWindow: ${model.contextWindow}`,
        `            maxTokens: ${model.maxTokens}`,
        `            input: [${(Array.isArray(model.input) && model.input.length > 0 ? model.input : DEFAULT_MODEL_INPUT).map((item) => JSON.stringify(item)).join(', ')}]`,
        `            reasoningEfforts:`,
        ...Object.entries(model.reasoningEfforts).map(([level, wire]) =>
          wire === null ? `              ${level}:` : `              ${level}: ${wire}`,
        ),
        ...(model.compat && typeof model.compat === 'object'
          ? ['            compat:', ...Object.entries(model.compat).map(([key, value]) => `              ${key}: ${value}`)]
          : []),
      ].join('\n'))
      .join('\n')
    const rows = []
    if (input.makeDefault) {
      rows.push([
        '- id: agent-default-model',
        '  config:',
        `    provider: ${input.route}`,
        `    model: "${input.model}"`,
        ...(highestEffort(input.model) ? ['    reasoningEffort: max'] : []),
      ].join('\n'))
    }
    rows.push([
      '- id: llm-pi-ai',
      '  config:',
      '    providers:',
      `      ${input.route}:`,
      `        displayName: "${input.profile.displayName}"`,
      `        api: ${input.profile.api}`,
      `        baseURL: ${input.profile.baseURL}`,
      `        apiKeyEnv: ${input.profile.apiKeyEnv}`,
      ...(input.profile.reasoning ? [`        reasoning: ${input.profile.reasoning}`] : []),
      '        compat:',
      '          thinkingFormat: openai',
      '          supportsReasoningEffort: true',
      '          supportsUsageInStreaming: true',
      '          maxTokensField: max_tokens',
      '        models:',
      models,
    ].join('\n'))
    return rows.join('\n')
  }

  /**
   * Probe what the stored token can actually do.
   *
   * CNB reports a missing permission as `10023` naming the scope, but only for
   * the endpoint that was called, so a single failure says little. This walks the
   * handful of calls the panel makes and reports each one separately, which is
   * how "logged in but the repository list is empty" becomes a named cause.
   */
  async function diagnoseToken() {
    const record = await readRecord()
    if (record === undefined) {
      return { signedIn: false, hint: '尚未登录：请扫码登录，或在面板里粘贴一个访问令牌。' }
    }
    // The probe must carry the session too, or the self-check reports a scope
    // failure for a call the panel can actually complete through the session —
    // a red row for a working feature.
    const probe = new CnbApi({
      token: async () => record.token,
      api: apiOrigin,
      timeoutMs: requestTimeoutMs,
      web: webOrigin,
      session: async () => record.session,
    })
    /** @param {string} name @param {() => Promise<unknown>} run */
    const check = async (name, run) => {
      const before = probe.sessionUsed
      try {
        const value = await run()
        // Distinguish "the token itself is allowed" from "the session carried it":
        // both work, but only the second one means the token's scopes are short.
        const viaSession = probe.sessionUsed > before
        return { name, ok: true, viaSession, value }
      } catch (error) {
        return { name, ok: false, error: message(error), missingScopes: extractMissing(error) }
      }
    }
    const checks = []
    checks.push(await check('identity', async () => {
      const user = await probe.me()
      return { username: user?.username ?? null, nickname: user?.nickname ?? null, avatar: user?.avatar ?? null }
    }))
    checks.push(await check('repositories', async () => {
      const repos = await probe.myRepos({ pageSize: 1 })
      return { total: repos.total, first: repos.items[0]?.path ?? null }
    }))
    checks.push(await check('organizations', async () => {
      const groups = await probe.myGroups()
      return { count: groups.length, slugs: groups.slice(0, 5).map((group) => group.path ?? group.name) }
    }))
    checks.push(await check('quota', async () => {
      const groups = await probe.myGroups()
      const slug = groups[0]?.path ?? groups[0]?.name
      if (slug === undefined) return { skipped: 'no organization' }
      const summary = await probe.orgUsage(slug)
      return { slug, hasQuota: Boolean(summary.quota), hasUsage: Boolean(summary.used) }
    }))
    checks.push(await check('workspaces', async () => {
      const list = await probe.workspaces({ pageSize: 1 })
      return { total: list.total }
    }))

    /**
     * Classify a write probe.
     *
     * CNB checks the scope before it looks at the target, so aiming at something
     * that cannot exist separates the two outcomes without side effects. A 401 is
     * neither: the token is not accepted at all, and reporting that as "granted"
     * would turn an invalid token into a clean bill of health.
     * @param {unknown} error
     */
    const writeOutcome = (error) => {
      if (error instanceof CnbError && error.errcode === 10023) throw error
      if (error instanceof CnbError && (error.status === 401 || error.errcode === 16)) throw error
      return { permission: 'granted' }
    }

    // Write permissions, probed without side effects.
    checks.push(await check('workspace-control', async () => {
      try {
        await probe.stopWorkspace({ sn: DOCTOR_PROBE_SN })
        return { probe: 'unexpected-success', via: 'workspace' }
      } catch (error) {
        if (error instanceof CnbError && error.errcode === 10023) {
          // The account-wide stop is gated by account-engage, but the same
          // pipeline can be stopped through its repository, which only needs
          // repo-cnb-trigger — the permission that starting an environment
          // requires. Report the capability, not the endpoint.
          const missing = extractMissing(error)
          if (missing.some((scope) => scope.startsWith('account-engage:'))) {
            return { via: 'build', note: '账号级停止不可用，改用仓库级流水线停止（需要 repo-cnb-trigger）' }
          }
          throw error
        }
        return writeOutcome(error)
      }
    }))
    checks.push(await check('repo-create', async () => {
      const slug = (await probe.myGroups())[0]?.path ?? (await probe.myGroups())[0]?.name
      if (slug === undefined) return { skipped: 'no organization' }
      try {
        // A name CNB can never accept: the scope is still checked first, so this
        // distinguishes "no permission" from "permission, bad input".
        await probe.createRepo(slug, { name: '', visibility: 'private' })
        return { probe: 'unexpected-success' }
      } catch (error) {
        return { ...writeOutcome(error), slug }
      }
    }))
    checks.push(await check('repo-delete', async () => {
      try {
        await probe.deleteRepo(DOCTOR_PROBE_REPO)
        return { probe: 'unexpected-success' }
      } catch (error) {
        return writeOutcome(error)
      }
    }))
    const failing = checks.filter((entry) => !entry.ok)
    const missing = new Set()
    for (const entry of failing) for (const scope of entry.missingScopes ?? []) missing.add(scope)
    // A token CNB does not accept at all answers 401/16 before any scope check.
    const rejected = failing.length > 0 && failing.every((entry) => /未登录|not logged in|HTTP 401/i.test(String(entry.error)))
    const grants = [...missing].map((scope) => consoleGrantHint(scope.replace(/:.*/, ''))).filter(Boolean)
    const viaSession = checks.filter((check) => check.ok && check.viaSession === true).map((check) => check.name)
    return {
      signedIn: true,
      scopeRecorded: record.scope ?? null,
      checks,
      healthy: failing.length === 0,
      rejected,
      missingScopes: [...missing],
      grants,
      // Capabilities the token could not authorize but the stored session could.
      viaSession,
      sessionStored: typeof record.session === 'string' && record.session !== '',
      hint: failing.length === 0
        ? null
        : rejected
          ? 'CNB 不接受这个令牌（会话无效或令牌已被删除/过期）。请重新扫码登录，或粘贴一个仍有效的访问令牌。'
          : missing.size > 0
            ? `当前令牌缺少：${[...missing].join('、')}。这类令牌通常是按不带级别的名字创建的——CNB 会丢弃那种授权。请在本面板重新扫码登录（会按全权限重新签发），或在 CNB 令牌页重新勾选这些权限项。`
            : '部分接口失败但未指明权限项，请查看上面每一项的错误。',
    }
  }

  /**
   * Scope names a failed call reported.
   * @param {unknown} error
   * @returns {string[]}
   */
  function extractMissing(error) {
    if (error && Array.isArray(error.missingScopes)) return error.missingScopes
    return extractMissingScopes(message(error))
  }

  // ------------------------------------------------------------ cloud gateway

  /**
   * 新仓库没有 commit 就没有分支，而 `workspace/start` 必须要 branch。
   *
   * OpenAPI 不提供写文件的接口（`/-/git/contents` 只有 GET），但**内联 `config`
   * 触发的构建**跑在签出好的 `/workspace` 上，那里就是该仓库的最新代码。
   * 于是「写文件」的真实路径只有一条：在内联 stage 里 `git commit && git push`。
   *
   * 这条路径同时解决空仓库初始化：一次构建既写入脚手架，又建立 main 分支。
   * @param {{ repo: string, files: Array<{ path: string, content: string }>, message?: string, branch?: string }} input
   */
  async function writeFilesThroughBuild(input, cnb = client()) {
    const repo = requireRepo(input.repo)
    const branch = asString(input.branch) ?? 'main'
    const config = scaffoldCommitConfig({ files: input.files, message: input.message })
    const started = await cnb.startBuildWithConfig(repo, { branch, config, title: input.message ?? 'dsh-cnb: 写入网关脚手架' })
    const sn = asString(started?.sn)
    if (sn === undefined) throw new CnbError('平台没有返回构建号，无法确认脚手架是否写入', { body: started })
    const outcome = await waitForBuild(repo, sn, { timeoutMs: 180_000 }, cnb)
    return { repo, sn, branch, ...outcome }
  }

  /**
   * 轮询一次构建，直到它结束或超时。
   *
   * 平台把「已受理」和「已跑完」分得很开：`build/start` 立刻返回 sn 和
   * `didn't finish build yet`。要判断脚手架到底写没写进去，只能等状态收敛。
   * @param {string} repo @param {string} sn
   * @param {{ timeoutMs?: number, intervalMs?: number }} [options]
   */
  async function waitForBuild(repo, sn, options = {}, cnb = client()) {
    const timeoutMs = options.timeoutMs ?? 180_000
    const intervalMs = options.intervalMs ?? 2_000
    const deadline = Date.now() + timeoutMs
    let last = null
    while (Date.now() < deadline) {
      last = await cnb.buildStatus(repo, sn).catch((error) => ({ status: 'unknown', error: message(error) }))
      const status = String(last?.status ?? '')
      if (status === 'success' || status === 'failed' || status === 'canceled' || status === 'closed') {
        return { status, pipelineId: `${sn}-001`, detail: last }
      }
      await new Promise((resolve) => setTimeout(resolve, intervalMs))
    }
    return { status: 'timeout', pipelineId: `${sn}-001`, detail: last }
  }

  /**
   * 读一个 stage 的日志行。
   *
   * 日志是这条链路上唯一的回传通道：平台不会让 runner 回调任意地址（实测从
   * runner 打本机的 3080 是通的，但反过来让 stage 把结果 POST 回本机并不被支持），
   * 而 OpenAPI 能把 stage 日志读回来。
   * @param {string} repo @param {string} sn @param {string} stageId
   */
  async function readStageLog(repo, sn, stageId, cnb = client()) {
    const body = await cnb.buildStageLog(repo, sn, `${sn}-001`, stageId).catch((error) => {
      if (error instanceof CnbError) return { content: [], error: message(error) }
      throw error
    })
    const content = Array.isArray(body?.content) ? body.content : []
    // OpenRung can precede the gateway or market stage. Keep harvesting its original markers.
    if (stageId === 'stage-0' && content.some(line => String(line).includes('OpenRung ready on 127.0.0.1:17890'))) {
      return [...content.map(String), ...await readStageLog(repo, sn, 'stage-1', cnb)]
    }
    return content.map((line) => String(line))
  }

  /**
   * 环境“开起来了”但**流水线在 Prepare 阶段就失败**的判定。
   *
   * 这是最容易误判成成功的一种失败：`workspace/start` 痛快地返回了 `sn`，
   * 而真正的容器一个都没创建。实测（2026-12，本环境）原文：
   *
   *   Pipeline prepare error: Running CPU workspaces (6) have reached the limit (6),
   *   cannot create new ones.
   *
   * 也就是**账号的并发环境配额满了**。此时 stage-0 是 `skipped`、日志一条都没有，
   * 采集循环会一直等 `MARKET_READY` 直到超时，最后报「stage 还没有打出 MARKET_READY
   * 标记」——把用户引向「模板有问题」的错误方向。
   *
   * 所以这里先读一次流水线状态：stage-0 没跑（skipped/未开始）且 Prepare 失败，
   * 就直接给出配额/准备的原始原因，不再空等。
   *
   * @param {string} repo @param {string} sn
   * @returns {Promise<{ failed: boolean, reason: string|null, prepareError: string|null }>}
   */
  async function detectPrepareFailure(repo, sn, cnb = client()) {
    const status = await cnb.buildStatus(repo, sn).catch(() => null)
    if (status === null) return { failed: false, reason: null, prepareError: null }
    const pipelines = status?.pipelinesStatus ?? {}
    const first = Object.values(pipelines)[0] ?? null
    if (first === null) return { failed: false, reason: null, prepareError: null }
    const stages = Array.isArray(first.stages) ? first.stages : []
    const stage0 = stages.find((row) => row?.id === 'stage-0')
    const prepare = stages.find((row) => row?.id === 'prepare')
    const stage0Ran = stage0 !== undefined && stage0.status !== 'skipped' && stage0.status !== 'pending'
    if (stage0Ran) return { failed: false, reason: null, prepareError: null }
    if (prepare?.status !== 'error') return { failed: false, reason: null, prepareError: null }

    /**
     * Prepare 失败时真正的错误在 prepare 阶段的日志尾巴上。只取最后几行 ——
     * 前面全是 docker pull 的正常输出，对用户没有价值。
     */
    const lines = await readStageLog(repo, sn, 'prepare', cnb)
    const text = lines.map((line) => line.replace(/\x1b\[[0-9;]*m/g, '')).join('\n')
    const quota = /Running CPU workspaces \((\d+)\) have reached the limit \((\d+)\)/i.exec(text)
    if (quota !== null) {
      return {
        failed: true,
        prepareError: text.split('\n').filter((line) => line.trim() !== '').slice(-3).join(' | '),
        reason:
          `这台账号的并发开发环境配额已满（${quota[1]}/${quota[2]}），平台拒绝了新的环境创建。` +
          '仓库和配置已经写好，等有空闲配额时在「模板市场 → 部署记录」里点「刷新地址」，' +
          '或在仓库页手动启动环境即可 —— 不需要重新部署。',
      }
    }
    const tail = text.split('\n').filter((line) => line.trim() !== '').slice(-3).join(' | ')
    return { failed: true, prepareError: tail, reason: `环境在 Prepare 阶段就失败了：${tail}` }
  }

  /**
   * 脚手架写进仓库的网关 key 与端口。
   *
   * key 落在仓库的 `.cnb.yml` 的 `env:` 里 —— 新仓库没有别的注入通道，而它的
   * 作用域就是这个仓库的网关。读回来是为了写进本机凭证库，让 dsh 能出示它。
   * @param {string} repo @param {string} branch
   */
  async function readScaffoldKey(repo, branch) {
    const file = await client().fileAt(repo, '.cnb.yml', branch).catch(() => ({ text: null }))
    if (typeof file.text !== 'string') return { key: null, port: DEFAULT_CLOUD_PORT }
    const keyMatch = /DSH_GW_KEY:\s*"([^"]+)"/.exec(file.text)
    const portMatch = /DSH_GW_PORT="(\d+)"/.exec(file.text)
    return {
      key: keyMatch === null ? null : keyMatch[1],
      port: portMatch === null ? DEFAULT_CLOUD_PORT : Number(portMatch[1]),
    }
  }

  /**
   * 全自动开通：建仓库 → 写脚手架 → 云原生启动 → 采集网关 → 写 provider。
   *
   * 每一步都返回它自己的结论，而不是「成功/失败」两个字：用户需要知道卡在哪，
   * 因为卡在「建仓库」是权限问题，卡在「采集」是环境没起来，两者要做的完全不同。
   *
   * @param {{
   *   org?: string, name?: string, visibility?: string, description?: string,
   *   image?: string, models?: string[], port?: number,
   *   route?: string, makeDefault?: boolean, waitMs?: number,
   * }} [input]
   */
  async function provisionGateway(input = {}) {
    const candidates = gatewayCandidates(input.models)
    const steps = []
    const record = (id, state, detail) => {
      steps.push({ id, state, detail, at: new Date().toISOString() })
      return steps[steps.length - 1]
    }

    // 1) 组织：没给就用账号的第一个组织（面板上「一键」不该先问).
    let org = asString(input.org)
    if (org === undefined) {
      const groups = await client().myGroups()
      const first = groups.map((group) => asString(group.path ?? group.name)).filter(Boolean)[0]
      if (first === undefined) throw new CnbError('这个账号没有任何组织，无法建仓库')
      org = first
    }
    record('group', 'ok', org)

    // 2) 仓库：名字可以指定，也可以是「再来一个」。
    //
    // 名字冲突（10009）必须自己消化，不能当成失败：一次开通要几十秒，用户看到报错
    // 后立刻重试，或者上一次请求在客户端超时但服务端已经建好仓库，都会撞上同名。
    // 指定了名字时冲突是真冲突（该报错）；自动生成的名字则换一个后缀重试 ——
    // 用户的意图是「再开一个」，不是「必须叫这个名字」。
    const explicitName = asString(input.name)
    let name = explicitName ?? defaultRepoName()
    let repo
    const conflicts = []
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        await client().createRepo(org, {
          name,
          visibility: asString(input.visibility) ?? 'private',
          description: asString(input.description) ?? '由 dsh-cnb 自动创建：托管 CNB AI 网关代理',
        })
        repo = `${org}/${name}`
        record('repo', 'ok', repo)
        if (conflicts.length > 0) record('repo.renamed', 'ok', { tried: conflicts, used: name })
        break
      } catch (error) {
        if (isMissingScope(error, 'group-resource')) {
          // 会话路径：缺 scope 时 client 已经自动改走过 cnb.cool 的会话接口。
          // 走到这里说明会话也没权限，给出可执行的下一步。
          record('repo', 'failed', message(error))
          throw new CnbError(
            `新建仓库需要 group-resource:rw：${message(error)}。`
              + '扫码登录会按全权限重新签发令牌；若账号在这些组织里是管理员，插件也会用登录会话代替令牌完成。',
            { body: { step: 'repo', org, name } },
          )
        }
        /**
         * 组织不存在 / 无权访问。
         *
         * 平台对这种情况的原始答复是干巴巴的 `Resource not found. (errcode 5)`，
         * 用户看不出是「组织名打错了」还是「平台坏了」。面板现在改成下拉选组织，
         * 正常路径碰不到这个错误；但手填入口还在（读不到清单时），而且旧书签里
         * 也可能存着已删除的组织名，所以这条错误必须说人话。
         */
        const notFound = error instanceof CnbError
          && (error.errcode === 5 || /Resource not found/i.test(message(error)))
        if (notFound) {
          record('repo', 'failed', message(error))
          throw new CnbError(
            `组织 ${org} 不存在，或这个账号在它里面没有建仓库的权限（${message(error)}）。`
              + '在「组织」下拉里重新选一个 —— 列表来自当前账号的真实成员关系。',
            { body: { step: 'repo', org, name } },
          )
        }
        const conflict = error instanceof CnbError
          && (error.errcode === 10009 || /conflicts with an existing resource/i.test(message(error)))
        if (!conflict) {
          record('repo', 'failed', message(error))
          throw error
        }
        conflicts.push(name)
        if (explicitName !== undefined) {
          record('repo', 'failed', message(error))
          throw new CnbError(
            `${org}/${explicitName} 已经存在（errcode 10009）。换一个仓库名，或留空让插件自动生成。`,
            { body: { step: 'repo', org, name: explicitName } },
          )
        }
        // 自动名：加一个短后缀再来。时间戳只到秒，同一秒内的两次调用仍会撞。
        name = `${defaultRepoName()}-${Math.random().toString(36).slice(2, 6)}`
      }
    }
    if (repo === undefined) {
      record('repo', 'failed', `连续 ${conflicts.length} 次名字冲突`)
      throw new CnbError(
        `连续 ${conflicts.length} 次生成的名字都已被占用，请显式指定仓库名`,
        { body: { step: 'repo', org, conflicts } },
      )
    }

    // 3) 脚手架：key 先定下来，仓库自带，环境重启后仍然一致。
    //
    // `models` 是**候选**，不是最终清单：云环境启动时会逐个真调用，按上游错误码
    // 判定哪些真的能用（见 lib/model-catalog.js）。没给就带一整套候选，让发现
    // 自己去筛 —— 这正是「模型不止一个」被写死成一张表时要修掉的地方。
    const key = mintGatewayKey()
    const port = asNumber(input.port, DEFAULT_CLOUD_PORT)
    // 核数：默认 2 核 4G，别再吃平台默认档。这个环境只跑一个转发进程，
    // 每多一核就是按秒计的开发核时，挂一天就是成倍的额度。
    const cpus = runnerCpus(input.cpus, DEFAULT_GATEWAY_CPUS)
    const files = buildScaffold({ key, port, models: candidates, repo, cpus })
    // buildScaffold 生成的 .cnb.yml 用的是默认 key 占位；这里用真实值重写一份，
    // 保证仓库里自带 key，而本机不必再回读。
    const withKey = files.map((file) => (file.path === '.cnb.yml'
      ? { ...file, content: scaffoldCnbYml({ port, models: candidates, key, cpus, ...(asString(input.image) === undefined ? {} : { image: asString(input.image) }) }) }
      : file))
    let wrote
    try {
      wrote = await writeFilesThroughBuild({
        repo,
        files: withKey,
        message: 'chore: dsh-cnb gateway scaffold',
      })
      const logLines = wrote.status === 'success' ? await readStageLog(repo, wrote.sn, 'stage-0') : []
      const pushed = logLines.some((line) => line.includes('SCAFFOLD_WRITTEN=1'))
      record('scaffold', wrote.status === 'success' && pushed ? 'ok' : 'failed', {
        sn: wrote.sn,
        pushed,
        status: wrote.status,
        tail: logLines.slice(-8),
      })
    } catch (error) {
      record('scaffold', 'failed', message(error))
      throw new CnbError(`写入网关脚手架失败：${message(error)}`, { body: { step: 'scaffold', repo } })
    }

    // 4) 云原生启动：新仓库的第一条 main 流水线，会跑 .cnb.yml 里的 vscode 环境。
    let workspace
    try {
      workspace = await openEnvironment({ repo, branch: 'main' })
      record('launch', 'ok', { sn: workspace.sn, url: workspace.url })
    } catch (error) {
      record('launch', 'failed', message(error))
      rememberDeployment({ repo, org, name, owner, code: template.c, template: template.n,
        branch: 'main', failurePhase: 'launch', ready: false, launched: false, plan: planSummary(plan) })
      throw new CnbError(`云原生启动失败：${message(error)}`, { body: { step: 'launch', repo } })
    }

    // 5) 采集：读环境流水线的 stage 日志，拿公开地址与 key。
    const harvest = await harvestGatewayFromLogs({
      repo,
      sn: asString(workspace.sn),
      waitMs: asNumber(input.waitMs, 240_000),
    })
    record('harvest', harvest.ok ? 'ok' : 'failed', harvest)
    if (!harvest.ok) {
      throw new CnbError(
        `没能从云环境里采集到网关地址：${harvest.reason}。` +
          '环境刚起来时 stage 需要几十秒；可以稍后点「重新采集」，或打开环境的构建日志确认 pod 是否启动。',
        { body: { step: 'harvest', harvest, repo } },
      )
    }

    // 6) 校验：从本机真打一次这个公网地址，确认端口预览、key、上游三者都通。
    //
    // 用清单里的第一个模型探：它是云端实测可用的那一个，拿它验证才能把「端口
    // 预览没映射」与「这个模型没开通」分开。清单顺序已由探测结果决定。
    // 传整份清单而不是只传第一个：探针会按顺序试到第一个出字的模型，
    // 清单里某个 id 临时不可用时不会把整条链路判成不通。
    const verify = await verifyCloudGateway({ url: harvest.url, key: harvest.key ?? key, model: harvest.models[0], models: harvest.models })
    record('verify', verify.ok ? 'ok' : 'failed', verify)

    // 7) provider：写进 llm-pi-ai，并把 key 存进凭证库。
    /**
     * 路由名与 key 引用都按组织派生，**不再全局共用一份**。
     *
     * 原来两者都是写死的（`cnb-gateway` / `DSH_CLOUD_GW_KEY`），于是导入第二个
     * 组织的网关等于覆盖第一个：`llm-pi-ai.providers` 是按路由名索引的字典，
     * 同一个名字就是同一个槽位。更隐蔽的是 key —— 共用一个引用名时，第二个
     * 组织的 key 会把第一个顶掉，第一个路由从此每次 401，而界面上它还在。
     *
     * 现在 `cnb-yvkongzhuimeng` 与 `cnb-catboy98` 各自独立，模型选择器里能同时
     * 列出两个组织的模型。
     *
     * 显式传 `route` / `apiKeyEnv` 时仍然尊重调用方的选择（面板留了手填口，
     * 测试也要能钉死名字）。
     */
    const explicitRoute = asString(input.route)
    const route = explicitRoute === undefined ? routeForOrg(org) : normalizeProviderRoute(explicitRoute).route
    const keyRef = asString(input.apiKeyEnv) ?? keyRefForOrg(org)
    const storedSettings = (await readModelImportSettingsSafe().catch(() => ({ settings: null }))).settings
    const importedProfiles = buildImportedModelProfiles(harvest.models, storedSettings)
    const provider = await wireCloudProvider({
      repo,
      baseURL: harvest.url,
      key: harvest.key ?? key,
      models: importedProfiles.length > 0 ? importedProfiles : harvest.models,
      route,
      apiKeyEnv: keyRef,
      /**
       * 「设为默认」只在**第一次**接入时默认打开。
       *
       * 之后的每次接入都是「再加一个组织」，不应该把用户正在用的默认模型
       * 偷偷换掉 —— 那会让人以为「怎么突然换模型了」。显式传 true 才改。
       */
      makeDefault: input.makeDefault === true,
    })
    record('provider', provider.written || provider.overridden === true ? 'ok' : 'failed', provider)

    return {
      repo,
      org,
      name,
      port: harvest.port ?? port,
      cpus,
      steps,
      harvest,
      verify,
      provider,
      // 对外清单是云端实测出来的，不是插件里那张候选表；差别要在结果里说清楚。
      models: harvest.models,
      discovery: harvest.discovery ?? null,
      ready: verify.ok === true && (provider.written === true || provider.overridden === true),
    }
  }

  /**
   * 从环境流水线的 stage 日志里取网关标记，必要时重试。
   *
   * 环境刚创建时流水线还在 Prepare，日志读回来是 404；这不是失败，是「还没到」。
   * 所以这里按 timeoutMs 轮询，直到出现 READY 或明确错误标记。
   *
   * @param {{ repo: string, sn?: string, waitMs?: number }} input
   */
  async function harvestGatewayFromLogs(input) {
    const repo = requireRepo(input.repo)
    const deadline = Date.now() + (input.waitMs ?? 240_000)
    let sn = asString(input.sn)
    const tried = []
    while (Date.now() < deadline) {
      if (sn === undefined) {
        // 没给 sn 就按仓库找最近一条运行中的环境。
        const list = await client().workspaces({ page: 1, pageSize: 20, slug: repo }).catch(() => ({ items: [] }))
        const running = list.items.find((item) => String(item?.status ?? '').startsWith('running')) ?? list.items[0]
        sn = asString(running?.sn)
      }
      if (sn !== undefined) {
        const markers = parseGatewayMarkers(await readStageLog(repo, sn, 'stage-0'))
        tried.push({ sn, at: new Date().toISOString(), ready: markers.ready === '1', error: markers.error ?? null })
        if (markersComplete(markers)) {
          const models = gatewayCandidates(splitModels(markers.models))
          return {
            ok: true,
            repo,
            sn,
            url: markers.url,
            key: markers.key,
            port: markers.port === undefined ? null : Number(markers.port),
            models,
            // 探测结论：云端真的逐个调过，这里把「为什么少了某个模型」一并带回来。
            discovery: {
              summary: markers.discovered ?? null,
              notEntitled: splitModels(markers.notEntitled),
              unknown: splitModels(markers.unknown),
              discovered: markers.discovered !== undefined,
            },
            reason: null,
            tried: tried.slice(-6),
          }
        }
        if (typeof markers.error === 'string') {
          return { ok: false, repo, sn, url: null, key: null, port: null, models: [], discovery: null, reason: markers.error, tried: tried.slice(-6) }
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 5_000))
    }
    return {
      ok: false,
      repo,
      sn: sn ?? null,
      url: null,
      key: null,
      port: null,
      models: [],
      discovery: null,
      reason: sn === undefined ? '这个仓库还没有启动过环境' : '环境里的 stage 还没有打出就绪标记',
      tried: tried.slice(-6),
    }
  }

  /**
   * 从本机真打一次云网关，确认整条链路通。
   *
   * 这一步不能省：端口预览是否映射、key 是否一致、上游是否放行模型，只有真发一次
   * 请求才能同时验证。失败时把归类结果带回去 —— 「域名没映射」与「模型没开通」
   * 是两种完全不同的处理。
   *
   * ## 为什么预算不能是 16（2026-12 真机复现）
   *
   * 推理型模型（`hy4` / `hy4-flash` / `step-5*`）**先写 reasoning_content 再写
   * content**，两者共用同一个 `max_tokens`。给 16 时预算全被思考吃掉，`content`
   * 是空串、`finish_reason` 是 `length` —— 面板于是报「没有收到有效回复 ·
   * 测试输出已达长度限制」，读起来像网关坏了，其实整条链路好得很，只是探针太抠。
   * 实测：同一句话把预算提到 64 就稳定回「OK」。
   *
   * 所以探针预算取 {@link VERIFY_MAX_TOKENS}，并且**空 content 时回退读
   * reasoning_content**：只要上游出过字，就说明端口预览、key、模型三者都通。
   *
   * ## 为什么要逐个换模型试
   *
   * 面板点「测试当前网关」时用的是清单里第一个模型。但清单是**云端探测时**的结论：
   * 组织额度用尽、模型下架、上游临时拒绝，都会让这一个 id 失败，而其余 id 仍然
   * 可用。一次失败就下结论「网关不通」是错的判断。这里按清单顺序试，第一个能
   * 出字的就是结论，并把它写成 `model`，面板据此显示「哪个模型通过」。
   *
   * @param {{ url: string, key: string, model?: string, models?: string[] }} input
   */
  async function verifyCloudGateway(input) {
    const base = input.url.replace(/\/+$/, '')
    const explicit = asString(input.model)
    const declared = Array.isArray(input.models) ? input.models.map((entry) => asString(entry)).filter(Boolean) : []
    /**
     * 候选顺序：显式指定的 → 声明清��� → 候选表。去重且保序，因为第一个能出字的
     * 会被写成结论；顺序决定「默认验证哪个」。
     */
    const tried = []
    for (const id of [...(explicit === undefined ? [] : [explicit]), ...declared, ...DEFAULT_CANDIDATES]) {
      if (id !== undefined && !tried.includes(id)) tried.push(id)
    }
    const started = performance.now()
    const elapsed = () => Math.round(performance.now() - started)

    try {
      const health = await fetch(`${base.replace(/\/v1$/, '')}/health`, { signal: AbortSignal.timeout(15_000) })
      await health.text()
      if (!health.ok) {
        return { model: tried[0] ?? null, base, elapsedMs: elapsed(), ok: false, kind: 'health', reason: `健康检查返回 ${health.status}` }
      }
    } catch (error) {
      return { model: tried[0] ?? null, base, elapsedMs: elapsed(), ok: false, kind: 'network', reason: message(error) }
    }

    /** 每个模型一条结论；失败的留着，成功的取第一条。 */
    const attempts = []
    for (const model of tried) {
      const result = await probeVerifyModel({ base, key: input.key, model })
      attempts.push(result)
      if (result.ok) return { ...result, base, elapsedMs: elapsed(), attempts, tried }
      if (result.stop === true) break
    }

    /**
     * 全失败：把**最有用**的那条带回去。优先与模型无关的失败（网络、鉴权、渠道），
     * 那才是根因；只有全是模型侧问题时才报第一个模型的结论。
     */
    const root = attempts.find((entry) => entry.stop === true)
      ?? attempts.find((entry) => entry.kind === 'network')
      ?? attempts[0]
    return {
      model: root?.model ?? null,
      base,
      elapsedMs: elapsed(),
      ok: false,
      ...(root ?? { kind: 'network', reason: '没有可用的模型候选' }),
      attempts,
      tried,
    }
  }

  /**
   * 探针预算：16 会被推理模型的思考吃掉，64 能让它们把「OK」写进 content。
   * 上限仍然很小 —— 校验要快、要便宜，它只判断「通不通」。
   */
  const VERIFY_MAX_TOKENS = 64

  /**
   * 用单个模型真打一次网关。
   *
   * `ok` 表示「这条链路对得起这个模型」：HTTP 2xx 且出过字（content 或
   * reasoning_content 任一非空）。空回复按 finish_reason 分两种说法：`length`
   * → 预算不足，其它 → 真的没出字。
   *
   * `stop: true` 表示「别再换模型试了」：鉴权、渠道、网络这类失败与模型无关。
   *
   * ## 为什么探针必须说流式
   *
   * 上游 `/-/ai-ide/v2` **拒绝非流式请求**：`stream:false` 直接答
   * `{"code":11101,"msg":"Non-stream chat request is currently not supported"}`
   * （2026-12-13 实测，两种模型、两种预算都一样）。
   *
   * 现在就打 v2 的时候，能不能过全看中间那层代理有没有替我们聚合成 JSON ——
   * 有就侥幸通过，没有就把一条本来完全正常的链路判成「网关坏了」。这种「校验
   * 结果取决于部署形态」的探针没有价值。所以这里自己走流式并把分片拼起来，
   * 与真实调用完全同路：真实调用也是流式。
   *
   * @param {{ base: string, key: string, model: string }} input
   */
  async function probeVerifyModel(input) {
    const at = Date.now()
    try {
      const response = await fetch(`${input.base}/chat/completions`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${input.key}`,
          'content-type': 'application/json',
          accept: 'text/event-stream',
        },
        body: JSON.stringify({
          model: input.model,
          stream: true,
          messages: [{ role: 'user', content: '回复 OK 两个字母即可' }],
          max_tokens: VERIFY_MAX_TOKENS,
        }),
        signal: AbortSignal.timeout(60_000),
      })
      /** 上游是 SSE；聚合层（若有）会回 JSON。两种都得能吃。 */
      const contentType = String(response.headers.get('content-type') ?? '')
      const text = await response.text()
      let data
      let streamed
      if (/\btext\/event-stream\b/i.test(contentType) || /^\s*data:/.test(text)) {
        streamed = aggregateProbeStream(text, input.model)
        data = streamed.completion
      } else {
        try { data = JSON.parse(text) } catch { /* HTML preview or invalid response */ }
      }
      if (!response.ok || data?.error || data?.errcode || (data?.code && !data?.choices)) {
        const reason = classifyGatewayError(response.status, text)
        const detail = data?.error?.message ?? data?.msg ?? data?.errmsg
        return {
          model: input.model,
          ok: false,
          status: response.status,
          kind: reason.kind,
          code: reason.code,
          label: reason.label,
          fix: reason.fix,
          reason: typeof detail === 'string' ? detail.slice(0, 300) : undefined,
          // 鉴权 / 渠道 / 网络与模型无关：换 id 只是白花往返。
          stop: reason.kind === 'fingerprint' || reason.kind === 'unauthorized'
            || reason.kind === 'network' || response.status >= 500,
          elapsedMs: Date.now() - at,
        }
      }
      const choice = data?.choices?.[0]
      const raw = choice?.message?.content
      const reasoning = choice?.message?.reasoning_content
      const content = typeof raw === 'string' ? raw.trim() : ''
      const thought = typeof reasoning === 'string' ? reasoning.trim() : ''
      /**
       * 回来的是不是同一个模型。
       *
       * 这一项以前没人查，而它恰好能抓到最贵的一类故障：v1 的 `/-/ai` 端点
       * 忽略 model 字段，任何 id 都回落到仓库默认模型 —— 链路「通」、有字、
       * 耗时正常，但用户在面板上选的模型根本没被用。只比对 model 字段才能发现。
       * 别名（hy4std→hy4）不算不一致，按 canonical id 比。
       */
      const served = typeof data?.model === 'string' && data.model !== '' ? data.model : null
      const mismatched = served !== null && canonicalModelId(served) !== canonicalModelId(input.model)
      if (content === '' && thought === '') {
        const truncated = choice?.finish_reason === 'length'
        return {
          model: input.model,
          served,
          ok: false,
          kind: truncated ? 'truncated' : 'invalid-response',
          label: truncated ? '模型出字但正文被预算截断' : '没有收到有效回复',
          /**
           * 这句话要能直接指导动作。早先只说「测试输出已达长度限制」，用户读不出
           * 「网关是好的、是这个模型话多」，于是把它当成接入失败。
           */
          fix: truncated
            ? `网关可达，但这个模型把 ${VERIFY_MAX_TOKENS} 个 token 全用在思考上。换一个非推理模型（如 deepseek-v4.1-flash）再测。`
            : '请检查网关地址和模型响应格式。',
          truncated,
          elapsedMs: Date.now() - at,
        }
      }
      /**
       * 只出思考也算通：端口预览、key、上游路由三者都已验证。回复优先取正文，
       * 正文为空时取思考的第一行 —— 面板上「回复「…」」那一栏不该是空的。
       */
      const reply = content === '' ? thought.split('\n')[0].slice(0, 80) : content
      return {
        model: input.model,
        served,
        requested: input.model,
        ok: true,
        kind: 'ok',
        reply,
        reasoningOnly: content === '',
        /** 路由不一致是**警告**不是失败：链路通，但选中的模型没被用。 */
        ...(mismatched ? { routedElsewhere: served } : {}),
        elapsedMs: Date.now() - at,
      }
    } catch (error) {
      return { model: input.model, ok: false, kind: 'network', reason: message(error), stop: true, elapsedMs: Date.now() - at }
    }
  }

  /**
   * 把一段 SSE 文本聚合成一个 `chat.completion` 形状。
   *
   * 只做探针需要的那点事：拼 content / reasoning_content、记 finish_reason、
   * 拿 model 与 usage。不做工具调用归并 —— 校验只发一句「回复 OK」。
   *
   * @param {string} text
   * @param {string} fallbackModel
   */
  function aggregateProbeStream(text, fallbackModel) {
    const row = { content: '', reasoning: '', finish: null }
    let model = null
    let usage = null
    for (const line of text.split(/\r\n|[\r\n]/)) {
      if (!line.startsWith('data:')) continue
      const frag = line.slice(5).trim()
      if (frag === '' || frag === '[DONE]') continue
      let event
      try { event = JSON.parse(frag) } catch { continue }
      if (typeof event?.model === 'string' && event.model !== '') model = event.model
      if (event?.usage != null) usage = event.usage
      for (const choice of event?.choices ?? []) {
        const delta = choice?.delta ?? {}
        if (typeof delta.content === 'string') row.content += delta.content
        if (typeof delta.reasoning_content === 'string') row.reasoning += delta.reasoning_content
        if (choice?.finish_reason) row.finish = choice.finish_reason
      }
    }
    return {
      completion: {
        model: model ?? fallbackModel,
        choices: [{ index: 0, message: { role: 'assistant', content: row.content, reasoning_content: row.reasoning }, finish_reason: row.finish }],
        ...(usage === null ? {} : { usage }),
      },
    }
  }

  /**
   * 把 provider 写进 `--patch` overlay 本身。
   *
   * 这是**唯一真正有效**的落点：patch 层对 `config` 是整体赋值
   * （`target[key] = value`，见 dsh-app-boot 的 applyPatches），所以只要 overlay
   * 定义了 `llm-pi-ai`，profile patch 里再写同样的条目也完全无效 —— 上层那份会把
   * 它整个盖掉。实测过：带 overlay 启动时，profile patch 里的路由在
   * `--dump-config` 里根本不出现。
   *
   * 代价与边界：
   *   · overlay 通常是部署脚本生成的，下次启动可能被重写 —— 所以这里把结果
   *     同时写进 profile patch（`writeProfilePatch`），脚本重写后至少本进程还
   *     能用；想长期生效要改脚本（README 里写了怎么做）。
   *   · 只改 `llm-pi-ai` 与 `agent-default-model` 两个条目，其余原样保留。
   *
   * @param {{ file: string, entry: Record<string, any>, route: string, defaultEntry?: Record<string, any> | null }} input
   * @returns {{ written: boolean, file: string, overlay: true, preserved: string[] }}
   */
  function writeOverlayPatch(input) {
    let before
    try {
      before = readFileSync(input.file, 'utf8')
    } catch (error) {
      return { written: false, file: input.file, reason: message(error) }
    }
    const existing = readProfileProviders(before, '# nothing')
    // 上面那次读用的是「从 marker 起」的语义；overlay 没有 marker，直接整文件读。
    const providers = readOverlayProvidersFromText(before)
    const preserved = [...providers.keys()].filter((name) => name !== input.route)

    const block = [
      '- id: llm-pi-ai',
      '  config:',
      '    providers:',
      ...preserved.flatMap((name) => [`      ${name}:`, ...indentLines(providerYamlLines(providers.get(name)), 8)]),
      `      ${input.route}:`,
      ...indentLines(providerYamlLines(input.entry), 8),
      ...(input.defaultEntry === null || input.defaultEntry === undefined
        ? []
        : ['- id: agent-default-model', '  config:', ...indentLines(flatYamlLines(input.defaultEntry), 4)]),
      '',
    ].join('\n')

    const cleaned = stripManagedEntries(before, '# dsh-cnb: never-matches')
    const next = `${cleaned.trimEnd()}\n\n${block}`
    try {
      writeFileSync(input.file, next, 'utf8')
    } catch (error) {
      return { written: false, file: input.file, reason: message(error) }
    }
    void existing
    return { written: true, file: input.file, overlay: true, preserved }
  }

  /**
   * 写进 profile 自己的 patch 层，让 HMR 立即生效。
   *
   * 这是本部署真正能用的一层：`--patch` overlay 的优先级高于 profile patch，
   * 所以 configEditor 拒绝写入；但 `profile/cordis.patch.yml` 由 HMR 监听，
   * 一改就 recompose —— 不需要重启进程，也不需要用户手工合并片段。
   *
   * 代价说清楚：overlay 里如果**也**定义了同一个 provider，overlay 赢。
   * 所以这里只在 overlay 没有该路由时写入，并在结果里说明是哪一层在生效。
   *
   * @param {{ providerId: string, entry: Record<string, unknown>, defaultEntry?: Record<string, unknown> | null, route: string, model: string, makeDefault: boolean }} input
   */
  async function writeProfilePatch(input) {
    // profile 目录以 loader 的 profileContext 为准：它才是「当前实际在跑的 profile」。
    // 用 DSH_PROFILE 或硬编码名字去猜，在别的 profile 上会写进另一个文件 ——
    // 那种失败看起来像「patch 层不存在」，实际是定位错了。
    const profileDir = asString(ctx.get('profileContext')?.dir)
    const home = harnessHome()
    const dir = profileDir !== undefined
      ? profileDir
      : home === undefined
        ? undefined
        : joinPath(home, 'profiles', asString(process.env.DSH_PROFILE) ?? 'web')
    if (dir === undefined) return { written: false, reason: '拿不到 profile 目录，无法定位 patch 层' }
    const file = joinPath(dir, 'cordis.patch.yml')
    if (!existsSync(file)) return { written: false, reason: `${file} 不存在` }

    const before = readFileSync(file, 'utf8')
    const marker = '# dsh-cnb: cloud gateway provider'

    /**
     * **必须保留已有的兄弟 provider。**
     *
     * patch 层对 `config` 是整体赋值（`target[key] = value`），不做深度合并 ——
     * 所以写 `providers: { cnb-gateway: … }` 会把同一层里原本的 `cnb`（或用户自己
     * 配的任意路由）**整个抹掉**。实测踩过：一个部署里 overlay 定义了 `cnb`，
     * profile patch 只写 `cnb-gateway`，最终组合里只剩后者，用户看到的就是
     * 「我配的那个供应商不见了」。
     *
     * 所以这里先读回 profile patch 自己已有的 providers，再把它们一起写出去。
     * 只认这一层：overlay（`--patch`）优先级更高，它的 provider 不需要也不该被
     * 复制过来 —— 复制会制造两份定义，并让日后改 overlay 失去意义。
     */
    const existingProviders = readProfileProviders(before, marker)
    const keep = [...existingProviders.keys()].filter((name) => name !== input.route)
    /**
     * overlay 里的 provider：**必须一起写出去**。
     *
     * 纠正上面那段旧注释的前提：patch 层对 `config` 是整体赋值，所以一旦这一层
     * 定义了 `providers`，overlay 那棵树就被替换掉了 —— 不复制同样的路由过去，
     * 结果就是「装了插件，原来的供应商消失」。这不是「制造两份定义」，而是
     * 「保住别人已有的那一份」；overlay 优先级更高，下次启动它自然赢回来。
     *
     * 已经被 profile patch 自己定义过的名字不重复写（后者是更新的一次）。
     */
    const inherited = (input.inherit ?? []).filter(([name]) => name !== input.route && !existingProviders.has(name))
    const block = [
      marker,
      '- id: llm-pi-ai',
      '  config:',
      '    providers:',
      // 先写兄弟 provider 的**原始行**：路由名那行 + 它下面的内容，都照原样贴回。
      // 不重新序列化是为了不改写用户/上次写入的格式，也避免「读进来再拼回去」
      // 这种转换里丢失字段。
      ...keep.flatMap((name) => existingProviders.get(name)),
      // overlay 的 provider 按画像重新序列化：它们是结构化数据，不是原始文本。
      ...inherited.flatMap(([name, profile]) => [`      ${name}:`, ...indentLines(providerYamlLines(profile), 8)]),
      `      ${input.route}:`,
      // provider 的字段必须比路由名深一级：路由在 6 格，字段在 8 格。
      ...indentLines(providerYamlLines(input.entry), 8),
      ...(input.makeDefault && input.defaultEntry !== undefined && input.defaultEntry !== null
        ? ['- id: agent-default-model', '  config:', ...indentLines(flatYamlLines(input.defaultEntry), 4)]
        : []),
      '',
    ].join('\n')

    const cleaned = stripManagedEntries(before, marker)
    /**
     * 空 profile patch 的内容是 `[]`（一个空 YAML 文档）—— 它不是「没有内容」，
     * 而是一个**值为空列表的文档**。直接往后追加 `- id: …` 会得到
     *   `[]` 换行 `- id: llm-pi-ai`
     * 而 YAML 只有**一个**文档槽：`[]` 已经占住了它，再跟一个列表就是语法错误
     * （实测：`failed to parse overlay … end of the stream or a document separator
     * is expected`）。全新安装的 profile 恰好就是这个形状，所以这是新用户必踩的
     * 第一步。
     *
     * 这里把「去掉空数组后的残余」当作真正的底稿：如果它只剩注释和空白，说明
     * 原来就是一个空文档，直接丢掉 `[]` 再写我们的条目即可。
     */
    const residue = cleaned
      .split('\n')
      .filter((line) => !/^\s*\[\]\s*$/.test(line))
      .join('\n')
    const onlyComments = residue
      .split('\n')
      .every((line) => line.trim() === '' || line.trim().startsWith('#'))
    const base = onlyComments ? '' : residue.trimEnd()
    const next = base === '' ? `${block}` : `${base}\n\n${block}`
    if (next === before) return { written: false, unchanged: true, file }
    writeFileSync(file, next, 'utf8')
    return {
      written: true,
      file,
      hot: true,
      preserved: [...keep, ...inherited.map(([name]) => name)],
    }
  }

  /**
   * 摘掉本插件管理的条目：`llm-pi-ai`、`agent-default-model`，以及我们自己的
   * marker 段。
   *
   * 为什么必须**整条摘**，而不是只裁掉 marker 之后的：同一个 profile patch 里
   * 可能有两条 `llm-pi-ai` —— 一条是 configEditor 正常写入的（没有 overlay 时
   * 走的就是它），一条是本插件为了绕过 overlay 自己追加的。只裁后一条会留下
   * 前一条，两份 `providers` 里各有一个同名路由，YAML 行为取决于解析器取哪个，
   * 实测表现是「新加的路由不见了」。
   *
   * 这里按顶层条目（`- id: …`）切块，只丢这两类，其它条目原样保留。
   * @param {string} text @param {string} marker
   */
  function stripManagedEntries(text, marker) {
    const managed = new Set(['llm-pi-ai', 'agent-default-model'])
    // 先去掉 marker 及其之后的内容（那是上一次由本插件追加的段）。
    const head = removeManagedBlock(text, marker)
    const lines = head.split('\n')
    const keep = []
    let skipping = false
    for (const line of lines) {
      // 顶层条目起点：`- id: xxx` 或 `- ` 后跟一个键。
      const topLevel = /^-\s+id:\s*(.*)$/.exec(line)
      if (topLevel !== null) {
        skipping = managed.has(topLevel[1].trim())
        if (skipping) continue
        keep.push(line)
        continue
      }
      // 非顶层条目开头（比如别处出现的 `- `），也要判断是否落在被跳过的块里。
      if (/^-\s/.test(line)) {
        const idLike = /^-\s+id:\s*(.*)$/.exec(line)
        if (idLike !== null) {
          skipping = managed.has(idLike[1].trim())
          if (skipping) continue
        }
        keep.push(line)
        continue
      }
      if (skipping) {
        // 块内所有缩进行都属于它；空行也一并丢掉，避免留下孤立空行。
        continue
      }
      keep.push(line)
    }
    return keep.join('\n')
  }

  /**
   * 读回本插件上一次写进 profile patch 的那些 provider，按名字索引**原始行**。
   *
   * 只解析自己那段（从 marker 到文件尾），不去理解整个 YAML —— 引入完整解析器
   * 只为改一个文件不划算，也会让 profile 多一个依赖。这里需要的信息很窄：
   * 「6 格缩进、以冒号结尾的行」就是一个 provider 路由名，它之后到下一个同级行
   * 之前都是它的内容。
   *
   * 每条结果都**包含路由名那一行**：写回时原样贴出即可，不必重新拼缩进 ——
   * 拼错一格 YAML 仍能解析，但路由会变成 null（本仓库踩过这个坑）。
   *
   * @param {string} text 整个 patch 文件
   * @param {string} marker 本插件那段的起始注释
   * @returns {Map<string, string[]>} 路由名 → 该 provider 的原始行（含路由名行）
   */
  function readProfileProviders(text, marker) {
    const found = new Map()
    const start = text.indexOf(marker)
    if (start < 0) return found
    const lines = text.slice(start).split('\n')
    let providersIndent = -1
    let current = null
    let buffer = []
    const flush = () => {
      if (current !== null) found.set(current, buffer)
      current = null
      buffer = []
    }
    for (const line of lines) {
      if (line.trim() === '') continue
      const indent = line.length - line.trimStart().length
      if (line.trim() === 'providers:') {
        providersIndent = indent
        continue
      }
      if (providersIndent < 0) continue
      // 回到 providers 的层级或更浅：这段 provider 定义结束。
      if (indent <= providersIndent) {
        flush()
        providersIndent = -1
        continue
      }
      const isRouteName = indent === providersIndent + 2 && /^[A-Za-z0-9_-]+:\s*$/.test(line.trim())
      const isEntryStart = indent <= providersIndent + 2 && !isRouteName
      if (isEntryStart) {
        flush()
        providersIndent = -1
        continue
      }
      if (isRouteName) {
        flush()
        current = line.trim().slice(0, -1)
        // 关键：路由名那一行也收进去，写回时整段照贴。
        buffer.push(line)
        continue
      }
      if (current !== null) buffer.push(line)
    }
    flush()
    return found
  }

  /**
   * 去掉上一次由本插件管理的那一段，避免重复追加。
   * @param {string} text @param {string} marker
   */
  function removeManagedBlock(text, marker) {
    const index = text.indexOf(marker)
    if (index < 0) return text
    return text.slice(0, index)
  }

  /**
   * 把若干 YAML 行统一缩进。
   * @param {string[]} lines @param {number} spaces
   */
  function indentLines(lines, spaces) {
    const pad = ' '.repeat(spaces)
    return lines.map((line) => (line === '' ? line : pad + line))
  }

  /**
   * provider 画像 → YAML 行（不含条目标题，调用方负责缩进）。
   *
   * 参数是 `llm-pi-ai` 的 provider 画像；`agent-default-model` 那种扁平条目走
   * {@link flatYamlLines}，两者形状不同，不能用一个函数猜。
   * @param {Record<string, any>} entry
   * @returns {string[]}
   */
  function providerYamlLines(entry) {
    /**
     * 这个函数同时服务两种输入：
     *   · 本插件自己构造的画像（字段齐全，`compat` 已定好）；
     *   · overlay 里读回来的原始画像（可能缺 displayName / compat / api）。
     * 后者按 pi-ai 的默认语义补齐，而不是原样写出 `undefined` —— 写出
     * `apiKeyEnv: undefined` 会让整个 provider 校验失败，而那正是「导入失败」的
     * 一种来源。
     */
    const lines = []
    if (typeof entry.displayName === 'string') lines.push(`displayName: ${JSON.stringify(entry.displayName)}`)
    lines.push(`api: ${entry.api ?? 'openai-completions'}`)
    lines.push(`baseURL: ${entry.baseURL}`)
    if (typeof entry.apiKeyEnv === 'string') lines.push(`apiKeyEnv: ${entry.apiKeyEnv}`)
    if (typeof entry.reasoning === 'string') lines.push(`reasoning: ${entry.reasoning}`)
    if (typeof entry.defaultMaxTokens === 'number') lines.push(`defaultMaxTokens: ${entry.defaultMaxTokens}`)
    const compat = entry.compat !== null && typeof entry.compat === 'object'
      ? entry.compat
      : { thinkingFormat: 'openai', supportsReasoningEffort: false, supportsUsageInStreaming: true, maxTokensField: 'max_tokens' }
    lines.push('compat:')
    for (const [key, value] of Object.entries(compat)) lines.push(`  ${key}: ${value}`)
    lines.push('models:')
    for (const model of entry.models ?? []) {
      lines.push(`  - id: ${JSON.stringify(model.id)}`)
      lines.push(`    name: ${JSON.stringify(model.name ?? model.id)}`)
      lines.push(`    contextWindow: ${model.contextWindow}`)
      lines.push(`    maxTokens: ${model.maxTokens}`)
      // 图片能力必须写成 pi-ai 认识的 `input`（text / image）；关闭 vision 时只写 text。
      const input = Array.isArray(model.input) && model.input.length > 0 ? model.input : DEFAULT_MODEL_INPUT
      lines.push(`    input: [${input.map((item) => JSON.stringify(item)).join(', ')}]`)
      // 推理能力要靠 `reasoningEfforts` 表达 —— pi-ai 的 modelProfile 只认
      // id/name/contextWindow/maxTokens/input/reasoningEfforts/compat，
      // 写 `reasoning: true` 会被 schema 静默忽略（不报错，也不生效）。
      const efforts = model.reasoningEfforts !== undefined && model.reasoningEfforts !== false
        ? Object.keys(model.reasoningEfforts)
        : (Array.isArray(model.efforts) ? model.efforts : [])
      if (efforts.length > 0) {
        lines.push('    reasoningEfforts:')
        for (const effort of efforts) {
          // `off` 的线上值必须是空 —— pi-ai 用「无值」表示这个档位不发思考参数。
          // 写成 `off: off` 会被当成一个名为 off 的强度传给上游。
          const wire = model.reasoningEfforts?.[effort]
          lines.push(wire === null || effort === 'off' ? `      ${effort}:` : `      ${effort}: ${wire ?? effort}`)
        }
      }
      // 多档位模型必须带 compat.supportsReasoningEffort，pi-ai 才会下发 reasoning_effort。
      if (model.compat !== undefined && model.compat !== null && typeof model.compat === 'object') {
        lines.push('    compat:')
        for (const [key, value] of Object.entries(model.compat)) lines.push(`      ${key}: ${value}`)
      }
    }
    return lines
  }
  /**
   * 扁平对象 → `key: value` 行（`agent-default-model` 用）。
   * @param {Record<string, unknown>} entry
   * @returns {string[]}
   */
  function flatYamlLines(entry) {
    return Object.entries(entry)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => (typeof value === 'string' ? `${key}: ${JSON.stringify(value)}` : `${key}: ${String(value)}`))
  }

  /**
   * 把云网关写成 `llm-pi-ai` 的 provider，并把 key 存进凭证库。
   *
   * key 走 credentials 的具名引用（`apiKeyEnv`），所以配置文件里没有任何明文；
   * 而 provider 是否存在决定了模型选择器里看不看得到 —— 只存 key 不写 provider
   * 正是「导入了但什么都没出现」的那种状态。
   *
   * @param {{ repo: string, baseURL: string, key: string, models: string[], route: string, makeDefault: boolean }} input
   */
  /**
   * 问云网关自己有哪些模型。
   *
   * 云端入口在启动时已经探测过一轮，把实测可用的写进 `/v1/models`；所以这一次
   * HTTP 比插件本地那张候选表权威得多。拿不到就返回 `null`，由调用方决定降级 ——
   * 不在这里编一个空清单出来。
   * @param {{ baseURL: string, key: string }} input
   * @returns {Promise<string[] | null>}
   */
  async function fetchModelsFromGateway(input) {
    const base = input.baseURL.replace(/\/+$/, '')
    try {
      const response = await fetch(`${base}/models`, {
        headers: { authorization: `Bearer ${input.key}` },
        signal: AbortSignal.timeout(15_000),
      })
      if (!response.ok) return null
      const body = await response.json()
      const ids = Array.isArray(body?.data)
        ? body.data.map((entry) => asString(entry?.id)).filter(Boolean)
        : []
      return ids.length > 0 ? ids : null
    } catch {
      return null
    }
  }

  async function wireCloudProvider(input) {
    const models = importModels(input.models)
    /**
     * 字符串模型 id 也应用用户保存的 vision/tier 设置：vision 映射成 pi-ai 的
     * input（text/image），tier 仅作界面元数据不写入 provider。这样
     * 「模型接入」导入后的模型
     * 能力字段完全一致（同一套 describeModel + cloudProviderProfile）。
     */
    let importSettings = null
    if (models.some((entry) => typeof entry === 'string')) {
      try {
        importSettings = (await readModelImportSettingsSafe()).settings
      } catch {
        importSettings = null
      }
    }
    /**
     * key 的落点可自定义：云网关走凭证库 + `DSH_CLOUD_GW_KEY`；
     * Issue 反代不校验 key，用一个固定的占位变量即可，不必污染云端那个 ref。
     */
    const ref = asString(input.apiKeyEnv) ?? CLOUD_KEY_REF
    if (input.storeKey !== false) {
      const credentials = await credentialsService()
      await credentials.set(ref, input.key)
    }

    const editor = ctx.get('configEditor')
    if (!editor) return { written: false, reason: '当前 profile 没有 configEditor，无法写入 provider', ref }

    const entries = editor.entries()
    const piEntry = entries.find((entry) => entry.options.id === 'llm-pi-ai')
      ?? entries.find((entry) => entry.options.name === '@deepseek-ai/dsh-llm-pi-ai')
    if (!piEntry) return { written: false, reason: 'profile 未挂载 @deepseek-ai/dsh-llm-pi-ai', ref }

    const profile = cloudProviderProfile({
      repo: input.repo,
      ...(input.displayName === undefined ? {} : { displayName: input.displayName }),
      baseURL: input.baseURL,
      apiKeyEnv: ref,
      /**
       * 元数据从 MODEL_CATALOG 取（实测过的上下文窗口 + 推理档位）。
       *
       * 兼容两种输入：模型 id 字符串，或已归一好的画像对象 —— 调用链上
       * 有的地方拿到的是 id 列表，有的是 describeModel 的结果。
       */
      models: models.map((entry) => (typeof entry === 'string'
        ? (importSettings === null
            ? describeModel(entry)
            : buildImportedModelProfile(entry, importSettings))
        : entry)),
    })
    const firstModelId = profile.models[0].id
    let written = false
    let overridden = false
    try {
      await editor.edit(piEntry, (current) => {
        const providers = current.providers && typeof current.providers === 'object' ? current.providers : {}
        return { ...current, providers: { ...providers, [input.route]: profile } }
      })
      written = true
    } catch (error) {
      if (!isOverlayRefusal(error)) throw error
      overridden = true
    }

    let defaultModel = null
    if (input.makeDefault) {
      const defaultEntry = entries.find((entry) => entry.options.id === 'agent-default-model')
      if (defaultEntry) {
        try {
          await editor.edit(defaultEntry, (current) => ({ ...current, ...modelSelection(input.route, firstModelId) }))
          defaultModel = { provider: input.route, model: firstModelId }
        } catch (error) {
          if (!isOverlayRefusal(error)) throw error
          overridden = true
        }
      }
    }

    /**
     * `--patch` 层赢过 configEditor，但 profile 自己的 patch 层由 HMR 监听。
     *
     * 这一步是把「生成了片段，请你自己合并」变成「已经写进去，正在生效」。
     * 只在 overlay 挡住了写入时才走，且 provider 已存在时不覆盖 —— 用户可能正是
     * 在 overlay 里精心配了那一路，插件不该抢。
     */    let hotPath = null
    if (written === false) {
      const overlay = readOverlayProviders()
      /**
       * overlay 里已有同名路由时，**只在它属于本插件时才更新**。
       *
       * 早先的逻辑是「有就一律不碰」，理由是「那多半是有人特意配的」。这条理由
       * 对**别人手写的**路由成立，对本插件自己写过的不成立 —— 后果是重跑一次
       * 开通（换了仓库、或插件升级后模型清单变了）拿不到新结果，配置里永远留着
       * 第一次写下的那份旧画像，用户看到的就是「明明重新开通了，模型还是那几个」。
       *
       * 判据用 `apiKeyEnv`：本插件写的路由一定指向自己的 key 引用。别人的路由
       * 用他们自己的 key，不会被误判。
       */
      const ownedRoute = overlay.get(input.route)
      const ours = ownedRoute !== undefined && ownedRoute.apiKeyEnv === CLOUD_KEY_REF
      if (ownedRoute !== undefined && !ours) {
        hotPath = { written: false, reason: `--patch 层已定义 ${input.route}（非本插件写入），不覆盖`, overlayOwnsRoute: true }
      } else {
        /**
         * 两条落点都走一遍，顺序很重要。
         *
         * **overlay 才是真正生效的那一层**：patch 层对 `config` 是整体赋值，所以
         * 只要 overlay 定义了 `llm-pi-ai`，profile patch 里写什么都白搭 —— 实测
         * 带 overlay 启动时，profile patch 里的路由在 `--dump-config` 里根本不出现。
         *
         * profile patch 仍然要写：overlay 常由部署脚本生成，下次启动可能被重写；
         * 那一份至少保住本进程与「脚本没重写」的情况。
         */
        const defaultEntry = input.makeDefault ? modelSelection(input.route, firstModelId) : null
        const overlaid = (() => {
          for (const layer of overridingLayers()) {
            if (layer.key !== '--patch') continue
            return writeOverlayPatch({ file: layer.value, entry: profile, route: input.route, defaultEntry })
          }
          return { written: false, reason: '没有 --patch 层' }
        })()
        const profiled = await writeProfilePatch({
          entry: profile,
          defaultEntry,
          route: input.route,
          model: firstModelId,
          makeDefault: input.makeDefault === true,
          inherit: [...overlay.entries()].filter(([name]) => name !== input.route),
        }).catch((error) => ({ written: false, reason: message(error) }))
        hotPath = {
          ...profiled,
          overlayLayer: overlaid,
          // 成功与否以 overlay 为准：只有它能让配置真正生效。
          written: overlaid.written === true || profiled.written === true,
        }
        if (hotPath.written === true) {
          written = true
          overridden = false
          if (input.makeDefault) defaultModel = { provider: input.route, model: firstModelId }
        }
      }
    }
    return {
      written,
      overridden: overridden && written === false ? true : false,
      route: input.route,
      baseURL: profile.baseURL,
      apiKeyEnv: ref,
      models: profile.models.map((model) => model.id),
      defaultModel,
      hotPath,
      ...(overridden
        ? {
            snippet: cloudOverlaySnippet({ route: input.route, profile, model: firstModelId, makeDefault: input.makeDefault }),
            hint: 'llm-pi-ai / agent-default-model 由更高优先级的 --patch 层接管，configEditor 不会写在它下面；把片段并入那份 overlay 即可生效。',
          }
        : {}),
    }
  }

  /**
   * 云网关的 overlay 片段。
   *
   * 与直连版本的结构一致，只差 baseURL 与凭证引用；单独写一份是为了让「云网关」
   * 这条路由在 overlay 里也能一眼认出来。
   * @param {{ route: string, profile: any, model: string, makeDefault: boolean }} input
   */
  function cloudOverlaySnippet(input) {
    const rows = []
    if (input.makeDefault) {
      rows.push([
        '- id: agent-default-model',
        '  config:',
        `    provider: ${input.route}`,
        `    model: "${input.model}"`,
        ...(highestEffort(input.model) ? ['    reasoningEffort: max'] : []),
      ].join('\n'))
    }
    rows.push([
      '- id: llm-pi-ai',
      '  config:',
      '    providers:',
      `      ${input.route}:`,
      `        displayName: "${input.profile.displayName}"`,
      `        api: ${input.profile.api}`,
      `        baseURL: ${input.profile.baseURL}`,
      `        apiKeyEnv: ${input.profile.apiKeyEnv}`,
      ...(input.profile.reasoning ? [`        reasoning: ${input.profile.reasoning}`] : []),
      '        compat:',
      '          thinkingFormat: openai',
      '          supportsReasoningEffort: true',
      '          supportsUsageInStreaming: true',
      '          maxTokensField: max_tokens',
      '        models:',
      ...input.profile.models.flatMap((model) => [
        `          - id: "${model.id}"`,
        `            name: "${model.name}"`,
        `            contextWindow: ${model.contextWindow}`,
        `            maxTokens: ${model.maxTokens}`,
        `            input: [${(Array.isArray(model.input) && model.input.length > 0 ? model.input : DEFAULT_MODEL_INPUT).map((item) => JSON.stringify(item)).join(', ')}]`,
        ...(model.reasoningEfforts && typeof model.reasoningEfforts === 'object'
          ? [
              '            reasoningEfforts:',
              ...Object.entries(model.reasoningEfforts).map(([level, wire]) =>
                wire === null || level === 'off' ? `              ${level}:` : `              ${level}: ${wire}`),
            ]
          : []),
        ...(model.compat && typeof model.compat === 'object'
          ? ['            compat:', ...Object.entries(model.compat).map(([key, value]) => `              ${key}: ${value}`)]
          : []),
      ]),
    ].join('\n'))
    return rows.join('\n')
  }

  /**
   * 面板持久化快照（按 CNB 账号分桶）：最近一次开通的云网关与 NPC 任务
   * 都已经有各自文件；这里补一份轻量的「当前面板状态」用于跨重启/重进恢复。
   * 注意：这里只存界面与可公开的元数据，不存密钥与令牌。
   */
  function panelStateFile() {
    const home = harnessHome()
    return home === undefined ? null : joinPath(home, 'dsh-cnb', 'panel-state.json')
  }
  function readPanelState() {
    const file = panelStateFile()
    if (file === null || !existsSync(file)) return { version: 1, accounts: {} }
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8'))
      if (parsed && typeof parsed === 'object' && parsed.version === 1 && parsed.accounts && typeof parsed.accounts === 'object') return parsed
    } catch {}
    return { version: 1, accounts: {} }
  }
  function writePanelState(doc) {
    const file = panelStateFile()
    if (file === null) return false
    try {
      mkdirSync(dirnamePath(file), { recursive: true, mode: 0o700 })
      const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`
      writeFileSync(tmp, `${JSON.stringify(doc, null, 2)}\n`, { mode: 0o600 })
      renameSync(tmp, file)
      return true
    } catch {
      return false
    }
  }
  async function panelStateOwner() {
    const id = await uiOwnerKey().catch(() => 'anonymous')
    return id || 'anonymous'
  }
  async function rememberCloudStateSnapshot() {
    try {
      const owner = await panelStateOwner()
      const doc = readPanelState()
      const prev = doc.accounts[owner] && typeof doc.accounts[owner] === 'object' ? doc.accounts[owner] : {}
      doc.accounts[owner] = {
        ...prev,
        cloud: {
          at: cloudState.at ?? null,
          ready: cloudState.ready === true,
          repo: cloudState.repo ?? null,
          route: cloudState.route ?? null,
          baseURL: cloudState.baseURL ?? null,
          apiKeyEnv: cloudState.apiKeyEnv ?? null,
          models: Array.isArray(cloudState.models) ? cloudState.models : [],
          port: cloudState.port ?? null,
        },
        updatedAt: new Date().toISOString(),
      }
      writePanelState(doc)
    } catch {
      // persistence is best-effort; never break an operation
    }
  }
  function isLoopbackOrInternalGateway(entry) {
    if (entry === null || entry === undefined) return false
    const base = String(entry.baseURL ?? '')
    if (base.startsWith('http://127.0.0.1') || base.startsWith('http://localhost')) return true
    return false
  }

  /** 云端网关的进度快照，供面板在开通后随时回看。 */
  async function cloudGatewayState() {
    const modelChoices = MODEL_CHOICES.map((entry) => ({
      id: entry.id,
      label: entry.label ?? entry.id,
      note: entry.note ?? null,
      // 倍率来自 CNB 模型面板；null = 面板未列出（不是 0，也不是免费）。
      rate: entry.rate ?? null,
      promoRate: entry.promoRate ?? null,
      contextWindow: entry.contextWindow,
      efforts: entry.efforts,
      defaultEffort: highestEffort(entry.id),
      vision: entry.vision,
      /** 品牌标识（hunyuan / deepseek / glm …），面板据此画出对应的品牌图标。 */
      brand: entry.brand ?? null,
    }))
    /**
     * 已经接入的**全部**组织网关。
     *
     * 这是多组织支持的关键信息：面板据此列出「哪些组织接过了」，并让用户在
     * 它们之间选哪一个是当前要测/要用的。早先这里只有一个 `baseURL`，多组织
     * 时第二个组织根本无处可见。
     */
    const gateways = gatewaysFromConfig()
    const active = gatewayFromConfig()
    // Fall back to the persisted panel snapshot when configEditor isn't available
    // yet (desktop startup / headless) so the panel can restore the last state.
    let snapshot = null
    try {
      const owner = await panelStateOwner()
      const doc = readPanelState()
      snapshot = doc.accounts[owner]?.cloud ?? null
    } catch {}
    const stateView = active === null && snapshot !== null ? snapshot : null
    return {
      modelChoices,
      /** @type {Array<{ org: string, repo: string, route: string, baseURL: string, apiKeyEnv: string, models: string[], active: boolean }>} */
      gateways: gateways.map((entry) => ({
        org: entry.org,
        repo: entry.repo,
        route: entry.route,
        baseURL: entry.baseURL,
        apiKeyEnv: entry.apiKeyEnv,
        models: entry.models,
        active: active !== null && active.route === entry.route,
      })),
      /**
       * 每个组织对应的默认路由名与凭证引用名。
       *
       * 面板要在用户选组织时**先显示**「会写成 cnb-xxx」，让人知道这次接入
       * 落到哪个槽位。返回函数在这里没意义（JSON 序列化会丢掉），所以对
       * 已知的每个组织直接算好。
       */
      naming: Object.fromEntries(gateways.map((entry) => [entry.org, {
        route: routeForOrg(entry.org),
        keyRef: keyRefForOrg(entry.org),
      }])),
      connected: Boolean(cloudState.baseURL || active?.baseURL || stateView?.baseURL),
      ready: cloudState.ready === true || stateView?.ready === true,
      at: cloudState.at ?? stateView?.at ?? null,
      repo: cloudState.repo ?? active?.repo ?? stateView?.repo ?? null,
      route: active?.route ?? cloudState.route ?? stateView?.route ?? null,
      baseURL: cloudState.baseURL ?? active?.baseURL ?? stateView?.baseURL ?? null,
      apiKeyEnv: cloudState.apiKeyEnv ?? active?.apiKeyEnv ?? stateView?.apiKeyEnv ?? null,
      models: cloudState.models ?? active?.models ?? stateView?.models ?? [],
      steps: cloudState.steps ?? [],
      stepsDefinition: PROVISION_STEPS,
      cloudPort: cloudState.port ?? stateView?.port ?? DEFAULT_CLOUD_PORT,
      markers: MARKERS,
    }
  }

  /** 读一次仍是活的云网关（面板「测一下」用）。 */
  async function probeCloudGateway(input = {}) {
    /**
     * 先定位「测哪一个网关」：显式 route/repo → 否则用配置认定的当前那一个。
     *
     * 多组织下这一步不能省。原来只有一套全局状态，`cloudState.baseURL` 就是
     * 唯一答案；现在配置里可能同时躺着 `cnb-yvkongzhuimeng` 与 `cnb-catboy98`，
     * 必须按 route 取到对应的 baseURL 与**它自己的** key 引用，否则会拿 A 组织
     * 的 key 去测 B 组织的地址，得到 401 并误判成「网关坏了」。
     */
    const selected = gatewayFromConfig({ route: asString(input.route), repo: asString(input.repo) })
    /**
     * 地址来源顺序：显式传入 → 选中网关的 baseURL → 内存状态 → **磁盘配置**。
     *
     * 加磁盘这一层是为了桌面端：`cloudState` 只活在本次进程里，桌面端每次启动
     * 都是新进程，重启后它就是空的 —— 于是「检验」会一个字都说不出地返回
     * 「还没有开通云网关」，而配置其实好端端地躺在 profile patch 里、模型也能正常用。
     * 用户看到的是「检验坏了」，不是「状态没恢复」。
     */
    const url = asString(input.url) ?? selected?.baseURL ?? cloudState.baseURL ?? currentBaseUrl({})
    if (url === undefined || url === null) return { ok: false, reason: '还没有开通云网关' }

    /**
     * key 引用：显式传入 → 选中网关自己的 apiKeyEnv → 默认常量。
     *
     * 每个组织的网关有自己的 key（随各自脚手架生成），引用名按组织派生。
     * 用错引用名会 401，所以这里必须跟着 route 走。
     */
    const keyRef = asString(input.apiKeyEnv) ?? selected?.apiKeyEnv ?? CLOUD_KEY_REF
    /**
     * 取 key：显式传入 → 凭证库 → **该引用名指向的环境变量**。
     *
     * `ctx.get('credentials')` 是同步取服务，和工具注册那个坑同源：桌面端/headless
     * 下服务可能还没就绪，取到 undefined，于是每次检验都报「凭证库里没有 ...」，
     * 而 key 明明就在进程环境里。
     */
    let key = asString(input.key)
    if (key === undefined) {
      const credentials = ctx.get('credentials')
      if (credentials !== undefined && typeof credentials.resolve === 'function') {
        key = (await credentials.resolve(keyRef).catch(() => undefined))?.value
      }
    }
    if (key === undefined || key === '') {
      const fromEnv = asString(process.env[keyRef])
      if (fromEnv !== undefined) key = fromEnv
    }
    /**
     * 兜底：按组织派生的引用名没找到时，回落到全局那个。
     *
     * 覆盖两种过渡情况：
     *   · 升级前接入的单例网关，key 存在 `DSH_CLOUD_GW_KEY` 里；
     *   · 用户手工把同一条 key 配进了全局变量。
     *
     * 只在「选中网关的引用名是全局默认，或它确实没存 key」时才回落，避免拿
     * 别的组织的 key 去测 —— 那种情况应该明确报错，而不是悄悄测错。
     */
    if ((key === undefined || key === '') && keyRef !== CLOUD_KEY_REF && selected !== null) {
      const isLegacy = selected.apiKeyEnv === CLOUD_KEY_REF
      if (isLegacy) {
        const credentials = ctx.get('credentials')
        if (credentials !== undefined && typeof credentials.resolve === 'function') {
          key = (await credentials.resolve(CLOUD_KEY_REF).catch(() => undefined))?.value
        }
        if (key === undefined || key === '') key = asString(process.env[CLOUD_KEY_REF])
      }
    }
    if (key === undefined || key === '') {
      return { ok: false, reason: `凭证库里没有 ${keyRef}，环境变量里也没有` }
    }
    /**
     * 模型的来源顺序：显式传入 → 选中网关自己的清单 → 内存状态 → 候选表。
     * 传给探针的是**整份清单**，它自己按顺序试到第一个出字的模型。
     */
    const declared = (selected?.models?.length ?? 0) > 0
      ? selected.models
      : Array.isArray(cloudState.models) && cloudState.models.length > 0
        ? cloudState.models
        : (gatewayFromConfig()?.models ?? [])
    return verifyCloudGateway({
      url,
      key,
      model: asString(input.model) ?? declared[0],
      models: declared,
    })
  }

  /**
   * 云网关承载的仓库路径，从**磁盘上的配置**读出来。
   *
   * 为什么不用 `configEditor`：它给的是 profile 层自己的条目，而本部署真正生效
   * 的那条 provider 常常写在 `--patch` overlay 里（启动脚本生成的）。实测过：
   * `configEditor.entries()` 读到的是空 providers，于是「哪个环境承载云网关」
   * 永远标不出来。
   *
   * 所以这里直接扫两层磁盘文件：profile 的 `cordis.patch.yml` 与各 `--patch`。
   * 认的标记是 displayName 里的 `(org/repo)` —— 那是 `wireCloudProvider` 写进去的。
   * 读不到就返回 null，不猜。
   * @returns {string | null}
   */
  function routeRepositoryFromConfig() {
    const candidates = []
    const profileDir = asString(ctx.get('profileContext')?.dir)
    if (profileDir !== undefined) candidates.push(joinPath(profileDir, 'cordis.patch.yml'))
    const home = harnessHome()
    if (home !== undefined) candidates.push(joinPath(home, 'cordis.patch.yml'))
    for (const layer of overridingLayers()) {
      if (layer.key === '--patch') candidates.push(layer.value)
    }
    for (const file of candidates) {
      let text
      try {
        text = readFileSync(file, 'utf8')
      } catch {
        continue
      }
      // overlay 优先级高，先扫它；同时按出现顺序取第一个带仓库路径的 displayName。
      const match = /displayName:\s*"?CNB 云网关 \(([^)]+\/[^)]+)\)"?/.exec(text)
      if (match !== null) return match[1].trim()
    }
    return null
  }

  /**
   * 从配置里认出**所有**云网关（每个组织一个）。
   *
   * ## 为什么从「找一个」改成「找全部」
   *
   * 早先接入只支持一个组织，所以这里返回第一个就够了。支持多组织之后这个
   * 假设不成立了：面板要列出「哪些组织已经接入」，用户要能在它们之间切，
   * 而「测试当前网关」要能针对指定的那一个测。只返回第一个会让第二个组织
   * 在界面上彻底消失 —— 而它其实好好地在配置里。
   *
   * 判据从「apiKeyEnv 等于固定常量」放宽到「apiKeyEnv 以 `DSH_CLOUD_GW_KEY`
   * 开头」：按组织派生的引用名是 `DSH_CLOUD_GW_KEY_<ORG>`，前缀匹配同时覆盖
   * 老的单例配置（`DSH_CLOUD_GW_KEY` 本身）。
   *
   * @returns {Array<{ repo: string, org: string, route: string, baseURL: string, apiKeyEnv: string, models: string[] }>}
   */
  function gatewaysFromConfig() {
    /** @param {Array<[string, any]>} providers */
    function collect(providers) {
      const found = []
      for (const [route, provider] of providers) {
        const match = /^CNB 云网关 \(([^)]+\/[^)]+)\)$/.exec(provider?.displayName ?? '')
        if (!match) continue
        const ref = asString(provider?.apiKeyEnv)
        /** 本插件写的路由一定指向自己的 key 引用（含按组织的派生名）。 */
        const ours = ref !== undefined && ref.startsWith(CLOUD_KEY_REF)
        if (!ours && !(ref === undefined && route === normalizeProviderRoute().route)) continue
        const models = Array.isArray(provider?.models)
          ? provider.models.map((entry) => (typeof entry === 'string' ? entry : entry?.id)).filter((id) => typeof id === 'string' && id !== '')
          : []
        const repo = match[1].trim()
        found.push({
          repo,
          org: repo.includes('/') ? repo.slice(0, repo.indexOf('/')) : repo,
          route,
          baseURL: provider.baseURL,
          apiKeyEnv: ref ?? CLOUD_KEY_REF,
          models,
        })
      }
      return found
    }

    const entries = ctx.get('configEditor')?.entries?.() ?? []
    const pi = entries.find((item) => item.options?.id === 'llm-pi-ai')
    const live = collect(Object.entries(pi?.options?.config?.providers ?? {}))
    if (live.length > 0) return live

    const candidates = overridingLayers().map((layer) => layer.value)
    const profileDir = asString(ctx.get('profileContext')?.dir)
    const home = harnessHome()
    if (profileDir) candidates.push(joinPath(profileDir, 'cordis.patch.yml'))
    else if (home) candidates.push(joinPath(home, 'profiles', asString(process.env.DSH_PROFILE) ?? 'web', 'cordis.patch.yml'))
    for (const file of candidates) {
      if (!existsSync(file)) continue
      try {
        const found = collect([...readOverlayProvidersFromText(readFileSync(file, 'utf8'))])
        if (found.length > 0) return found
      } catch {
        continue
      }
    }
    return []
  }

  /**
   * 单个云网关：指定 route（或 org/repo）时取那一个，否则取「当前默认模型
   * 所属的 provider」，最后退回第一个。
   *
   * 这样「当前网关」在多组织部署下仍然是确定的：用户切到哪个 provider，
   * 面板测的就是哪个，而不是永远测配置里的第一项。
   *
   * @param {{ route?: string, repo?: string }} [input]
   */
  function gatewayFromConfig(input = {}) {
    const all = gatewaysFromConfig()
    if (all.length === 0) return null
    const wantedRoute = asString(input.route)
    if (wantedRoute !== undefined) {
      return all.find((entry) => entry.route === wantedRoute) ?? null
    }
    const wantedRepo = asString(input.repo)
    if (wantedRepo !== undefined) {
      return all.find((entry) => entry.repo === wantedRepo) ?? null
    }
    /** 默认模型指向哪个 provider，就把它当成「当前网关」。 */
    const entries = ctx.get('configEditor')?.entries?.() ?? []
    const defaultEntry = entries.find((item) => item.options?.id === 'agent-default-model')
    const activeProvider = asString(defaultEntry?.options?.config?.provider)
    if (activeProvider !== undefined) {
      const hit = all.find((entry) => entry.route === activeProvider)
      if (hit !== undefined) return hit
    }
    return all[0]
  }

  /**
   * 全自动化：把守护 crontab 写进仓库，并给出当前每个环境的处置计划。
   *
   * `apply: false`（默认）只返回计划与片段；`apply: true` 才真写 `.cnb.yml`。
   * 默认不写是刻意的：`.cnb.yml` 里可能已经有别人维护的 crontab 段，写进去会
   * 覆盖它。用户明确要求「自动化」时才动手，而且返回里会说明写了什么。
   *
   * @param {{ repo?: string, gatewayRepo?: string, intervalMinutes?: number, image?: string, apply?: boolean, gatewayPort?: number, servicePort?: number }} [input]
   */
  async function keepaliveAutomate(input = {}) {
    const repo = requireRepo(input.repo ?? cloudState.repo ?? routeRepositoryFromConfig())
    const gatewayRepo = asString(input.gatewayRepo) ?? routeRepositoryFromConfig() ?? repo
    // 重建策略：默认 keep（不新建环境，省额度）；renew 需显式 opt-in。
    const renewPolicy = input.renewPolicy === 'renew' ? 'renew' : 'keep'
    const config = autoKeepaliveConfig({
      renewPolicy,
      repo,
      gatewayRepo,
      intervalMinutes: asNumber(input.intervalMinutes, 5),
      gatewayPort: asNumber(input.gatewayPort, DEFAULT_CLOUD_PORT),
      servicePort: asNumber(input.servicePort, 3080),
      ...(asString(input.image) === undefined ? {} : { image: asString(input.image) }),
    })

    // 当前每个环境该怎么处置，一并给出 —— 只有配置、没有判断是半个功能。
    let plan = null
    try {
      const list = await client().workspaces({ page: 1, pageSize: 100, slug: repo })
      /**
       * **只看最新的那一个环境**，不是全部历史。
       *
       * 实测踩过：workspace/list 会把所有历史环境都列出来（包括早先手动停掉的），
       * 逐个判一遍会让每条 closed 记录都得到「该 revive」，面板上于是出现一串
       * 「模型全部不可用 —— 先拉起」的红字，全是噪音；真去执行就白白烧掉好几次
       * 创建配额 —— 这正是本次要避免的事。
       *
       * 一个仓库在任一时刻只该有一个活跃环境，所以取最新的那个作为判断对象。
       */
      const items = [...(list.items ?? [])].sort(
        (a, b) => new Date(b.create_time ?? 0).getTime() - new Date(a.create_time ?? 0).getTime(),
      )
      const current = items.find((item) => String(item?.status ?? '') === 'running') ?? items[0]
      plan = current === undefined
        ? []
        : [{
            repo: current.slug ?? repo,
            sn: current.sn ?? null,
            status: current.status ?? null,
            ...planAction({
              status: current.status,
              create_time: current.create_time,
              isGateway: current.slug === gatewayRepo,
              renewPolicy: renewPolicy,
            }),
          }]
    } catch (error) {
      plan = [{ error: message(error) }]
    }

    if (input.apply !== true) {
      return {
        repo,
        gatewayRepo,
        cron: config.cron,
        applied: false,
        plan,
        yml: config.yml,
        note: '这是可以直接并入 .cnb.yml 的守护配置。传 apply: true 由插件写入（会覆盖 .cnb.yml 中已有的 crontab 段）。',
      }
    }

    // 先读现有内容再合并 —— 整文件覆盖会抹掉仓库里已有的 $: vscode 环境定义。
    const existingAutomate = await readRepoText({ repo, path: '.cnb.yml' })
    const mergedAutomate = mergeCrontab(existingAutomate, config.yml)
    const wrote = await writeFilesThroughBuild({
      repo,
      files: [{ path: '.cnb.yml', content: mergedAutomate }],
      message: 'chore(dsh-cnb): auto keepalive daemon',
    })
    return {
      repo,
      gatewayRepo,
      cron: config.cron,
      applied: wrote.status === 'success',
      plan,
      yml: config.yml,
      build: { sn: wrote.sn, status: wrote.status },
    }
  }

  /**
   * 自愈：provider 指向的地址如果已经失效，自动重新采集并改写。
   *
   * 这是「全部打通」缺的那一环。Runner 侧的重启脚本只能把新地址写进仓库，
   * 它改不到**本机**的 dsh 配置。所以本机需要一个看门逻辑：
   *
   *   1. 读当前 provider 的 baseURL；
   *   2. 打一次它的 /health；
   *   3. 不通 → 去订阅仓库里最新的环境，从 stage 日志重新采地址 → 改写配置。
   *
   * 触发时机可以手动，也可以由面板定时调用。它覆盖的正是「环境换了、地址变了、
   * 但本机配置还指着旧的」这种状态 —— 用户感知就是「模型突然全部失败」。
   *
   * @param {{ repo?: string, route?: string, force?: boolean }} [input]
   */
  async function selfHealGateway(input = {}) {
    const repo = requireRepo(input.repo ?? cloudState.repo ?? routeRepositoryFromConfig())
    const route = normalizeProviderRoute(input.route).route
    // 从磁盘读：自愈的场景就是「配置指向旧地址」，那个旧地址只能从配置里拿。
    const current = currentBaseUrl({ route })

    // 先看现在的地址通不通。通了就什么都不做 —— 自愈不应该无谓地改配置。
    let alive = false
    let probeError = null
    if (current !== null) {
      try {
        const response = await fetch(`${current.replace(/\/+$/, '').replace(/\/v1$/, '')}/health`, {
          signal: AbortSignal.timeout(12_000),
        })
        alive = response.ok
        await response.text().catch(() => '')
      } catch (error) {
        probeError = message(error)
      }
    }
    if (alive && input.force !== true) {
      return { repo, route, healed: false, baseURL: current, note: '当前地址可达，无需自愈' }
    }

    // 不通（或强制）：重新采集。环境可能已经被 Runner 重启过，地址在日志里。
    const harvest = await harvestGatewayFromLogs({ repo, waitMs: 90_000 })
    if (!harvest.ok) {
      return {
        repo,
        route,
        healed: false,
        baseURL: current,
        note: `未能取回新地址：${harvest.reason}`,
        probeError,
      }
    }
    if (harvest.url === current && input.force !== true) {
      return { repo, route, healed: false, baseURL: current, note: '采集到的地址与当前一致，但探测不通 —— 环境可能在启动中' }
    }

    const rewired = await wireCloudProvider({
      repo,
      baseURL: harvest.url,
      key: harvest.key ?? '',
      models: harvest.models,
      route,
      makeDefault: true,
    })
    cloudState = {
      ...cloudState,
      at: new Date().toISOString(),
      ready: true,
      repo,
      baseURL: harvest.url,
      apiKeyEnv: CLOUD_KEY_REF,
      models: harvest.models,
      port: harvest.port ?? DEFAULT_CLOUD_PORT,
    }
    void rememberCloudStateSnapshot()
    return {
      repo,
      route,
      healed: rewired.written === true || rewired.overridden === true,
      previous: current,
      baseURL: harvest.url,
      models: harvest.models.length,
      note: `地址已从 ${current ?? '(无)'} 更新为 ${harvest.url}`,
      probeError,
    }
  }

  /**
   * 当前 provider 实际指向的 baseURL，从磁盘配置读。
   *
   * 不能依赖 `cloudState`：它只活在本次进程里，重载后为空 —— 而自愈的核心场景
   * 恰恰是「配置指向旧地址」，那个旧地址必须从**配置文件**里读出来。
   * @param {{ route?: string }} [input]
   * @returns {string | null}
   */
  function currentBaseUrl(input = {}) {
    const route = normalizeProviderRoute(input.route).route
    const files = []
    const profileDir = asString(ctx.get('profileContext')?.dir)
    if (profileDir !== undefined) files.push(joinPath(profileDir, 'cordis.patch.yml'))
    const home = harnessHome()
    if (home !== undefined) files.push(joinPath(home, 'cordis.patch.yml'))
    for (const layer of overridingLayers()) {
      if (layer.key === '--patch') files.push(layer.value)
    }
    for (const file of files) {
      let text
      try {
        text = readFileSync(file, 'utf8')
      } catch {
        continue
      }
      // 找该路由块里的第一个 baseURL。overlay 优先（先扫它，命中即返回）。
      const idx = text.indexOf(`${route}:`)
      if (idx < 0) continue
      const match = /baseURL:\s*(\S+)/.exec(text.slice(idx))
      if (match !== null) return match[1].trim()
    }
    return cloudState.baseURL ?? null
  }

  /**
   * 把生成的 crontab 段**合并**进已有的 `.cnb.yml`，而不是覆盖整个文件。
   *
   * 这一条是血换来的。早先 `keepalive.automate` 直接整文件写入，把一个已经
   * 在正常工作的 `.cnb.yml` 覆盖掉了 —— 里面的 `$: vscode:` 环境定义、
   * `keepAliveTimeout: 18h`、以及启动网关的 stage 全部消失。后果不只是「守护
   * 没装上」，而是**这个仓库再也起不了开发环境**，而且从文件表面看不出异常
   * （它仍是一份合法的 YAML）。
   *
   * 合并规则：
   *   · 保留原有全部内容，包括注释与其它顶层键；
   *   · `$:` 块已存在 → 把 `crontab:` 子键插进去（同名则替换）；
   *   · 没有 `$:` 块 → 追加一个，只含 crontab。
   *
   * 只做文本层面的定位，不重新序列化整份 YAML —— 那会丢掉所有注释。
   *
   * @param {string} existing 现有 `.cnb.yml` 内容（可以是空串）
   * @param {string} snippet  生成的片段（以 `$:` 开头那段之后的部分）
   * @returns {string}
   */
  /**
   * 把一段 `$:` 下的**新事件**并进已有的 `.cnb.yml`。
   *
   * `mergeCrontab` 只认 `crontab:` 这一个键，所以用它写 issue 触发器会静默变成
   * 空操作 —— 实测踩过：构建报 success，文件却一字未改，然后 Issue 开着没人接。
   * 这类「写入成功但内容没变」比报错更难查。
   *
   * 这里按事件名判断：片段里每个 `  <event>:` 若在原文的 `$:` 块里已存在就整体替换
   * （同名事件只能有一个，平台不会合并两份），否则插到 `$:` 块末尾。
   *
   * 仍然只做文本定位，不重新序列化整份 YAML —— 那会丢掉所有注释。
   *
   * @param {string} existing 现有内容
   * @param {string} snippet  以 `$:` 开头或含 `  <event>:` 行的片段
   * @returns {string}
   */
  function mergeTopLevelEvents(existing, snippet) {
    const text = existing ?? ''
    const lines = snippet.split('\n')
    // 从片段里切出每个「顶级事件块」：以两个空格缩进的事件名开头，到下一个同类行为止。
    const blocks = []
    let current = null
    for (const line of lines) {
      const eventMatch = /^ {2}([a-z][a-z0-9._-]*):\s*$/.exec(line)
      if (eventMatch !== null) {
        if (current !== null) blocks.push(current)
        current = { name: eventMatch[1], lines: [line] }
        continue
      }
      if (current !== null) current.lines.push(line)
    }
    if (current !== null) blocks.push(current)
    if (blocks.length === 0) return text
    // 去掉每个块尾部的空行，避免越写越长。
    for (const block of blocks) {
      while (block.lines.length > 1 && block.lines[block.lines.length - 1].trim() === '') block.lines.pop()
    }

    if (text.trim() === '') {
      const out = ['$:']
      for (const block of blocks) out.push(...block.lines)
      return `${out.join('\n')}\n`
    }

    const target = text.split('\n')
    const dollarAt = target.findIndex((line) => /^\$:\s*$/.test(line) || /^\$:\s+\S/.test(line))
    if (dollarAt < 0) {
      const out = [text.trimEnd(), '$:']
      for (const block of blocks) out.push(...block.lines)
      return `${out.join('\n')}\n`
    }

    // `$:` 块的边界：下一个缩进 0 的非空行之前。
    let blockEnd = target.length
    for (let i = dollarAt + 1; i < target.length; i += 1) {
      const line = target[i]
      if (line.trim() === '') continue
      if (!/^\s/.test(line)) { blockEnd = i; break }
    }

    let body = target.slice(dollarAt + 1, blockEnd)
    for (const block of blocks) {
      // 现有块里同名事件：整体替换。
      const at = body.findIndex((line) => new RegExp(`^ {2}${block.name.replace(/\./g, '\\.')}:\\s*$`).test(line))
      if (at >= 0) {
        let end = body.length
        for (let i = at + 1; i < body.length; i += 1) {
          const line = body[i]
          if (line.trim() === '') continue
          if (/^ {2}[a-z]/.test(line)) { end = i; break }
        }
        body = [...body.slice(0, at), ...block.lines, ...body.slice(end)]
      } else {
        body = [...body, ...block.lines]
      }
    }

    return `${[...target.slice(0, dollarAt + 1), ...body, ...target.slice(blockEnd)].join('\n').trimEnd()}\n`
  }


  /**
   * 读取仓库里一个文本文件的内容；不存在就返回空串。
   *
   * 用来在写 `.cnb.yml` 之前取到现状 —— 不做这一步就只能整文件覆盖，
   * 而那会把别人辛苦配的环境定义一起抹掉（实测踩过，见 mergeCrontab 的注释）。
   *
   * @param {{ repo: string, path: string, ref?: string }} input
   * @returns {Promise<string>}
   */
  async function readRepoText(input) {
    const ref = input.ref ?? 'main'
    try {
      const { body } = await client().call(
        `/${requireRepo(input.repo)}/-/git/contents/${encodeURIComponent(input.path)}`,
        { query: { ref } },
      )
      const content = asString(body?.content)
      if (content === undefined) return ''
      return Buffer.from(content, 'base64').toString('utf8')
    } catch {
      // 文件不存在是正常情况（首次安装），不是错误。
      return ''
    }
  }

  function mergeCrontab(existing, snippet) {
    const text = existing ?? ''
    const trimmedSnippet = snippet.trimEnd()
    if (trimmedSnippet === '') return text
    // 从片段里取出 crontab 那几行（`  "crontab: ..."` 起到底）。
    const crontabAt = trimmedSnippet.search(/^\s*"crontab:/m)
    if (crontabAt < 0) return text
    const crontabBlock = trimmedSnippet.slice(crontabAt).trimEnd()

    if (text.trim() === '') return `$:\n${crontabBlock}\n`

    const lines = text.split('\n')
    /**
     * 找顶层 `$:` 行的位置。缩进 0、后面允许跟着内容或直接换行。
     * 用行首匹配而不是 `indexOf`：注释里也可能出现 `$:`。
     */
    const dollarAt = lines.findIndex((line) => /^\$:\s*$/.test(line) || /^\$:\s+\S/.test(line))
    if (dollarAt < 0) {
      // 没有 $: 块，追加一个。
      return `${text.trimEnd()}\n$:\n${crontabBlock}\n`
    }

    // 确定 $: 块的结束行：下一个缩进 0 且非空、非注释的行。
    let blockEnd = lines.length
    for (let i = dollarAt + 1; i < lines.length; i += 1) {
      const line = lines[i]
      if (line.trim() === '' || line.trimStart().startsWith('#')) continue
      if (!/^\s/.test(line)) { blockEnd = i; break }
    }

    // 该块里已经有 crontab 段就先摘掉（同一份 .cnb.yml 里两段 crontab 会互相覆盖）。
    const block = lines.slice(dollarAt + 1, blockEnd)
    const kept = []
    let skipping = false
    for (const line of block) {
      if (/^\s{2}"crontab:/.test(line)) { skipping = true; continue }
      if (skipping) {
        // crontab 段一直到下一个缩进 ≤2 的非空行为止。
        if (line.trim() === '') continue
        if (/^\s{2}(?!"crontab:)\S/.test(line) || /^\s{0,2}\S/.test(line)) skipping = false
        else continue
      }
      kept.push(line)
    }
    const merged = [...lines.slice(0, dollarAt + 1), ...kept, crontabBlock, ...lines.slice(blockEnd)]
    return `${merged.join('\n').trimEnd()}\n`
  }

  /**
   * 自动调配：按**剩余额度**决定每个环境该怎么办，默认全自动。
   *
   * 这一层要回答的是「不用用户管」到底怎么实现。要点是把资源账算清楚，
   * 而不是按固定时间重启：
   *
   *   · 开发额度是 `dev_in_sec`（核·秒）。一个 32 核环境跑满 18 小时要
   *     32 × 64800 = 2,073,600 核·秒 —— 一整天额度也就够一台半。
   *   · 所以「18 小时到点就重建」在额度有限时是**最坏**策略：它会在月中就把
   *     额度烧光，然后你想用也没有。
   *
   * 决策顺序（从省到费）：
   *
   *   1. 额度还能撑很多天 → 正常保活，到点按策略续；
   *   2. 额度开始紧张     → 降级：降低并发环境数（停掉非网关环境），
   *                          并把 CPU 降到能跑起来的最小值；
   *   3. 额度快见底       → 只在需要时开，用完就停（不追求"常驻"）。
   *
   * 「额度够不够」按**日均消耗**推：剩余额度 / 近 24 小时消耗 = 还能撑几天。
   * 这样比拿额度绝对值比阈值更贴近实际，因为它自动适应你的使用强度。
   *
   * @param {{ devTotal?: number, devUsed?: number, usedInLastDay?: number, runningCount?: number }} input
   * @returns {{
   *   level: 'ample' | 'tight' | 'critical',
   *   remainingHours: number,
   *   daysLeft: number | null,
   *   maxEnvironments: number,
   *   advice: string,
   * }}
   */
  function planQuota(input) {
    const total = Number(input.devTotal ?? 0)
    const used = Number(input.devUsed ?? 0)
    const remaining = Math.max(0, total - used)

    /**
     * 单台环境的核数。**默认 2 核** —— 这是云网关实际用的配置（2 核 4G）。
     *
     * 早先这里按 32 核估日均（把天数算小了好几倍），后来又按 4 核，
     * 都跟实际不符。网关本身很轻（模型在云端算），2 核足够，
     * 所以额度推算统一按 2 核来 —— 那才是真正在花的那份。
     */
    const cpus = parseCpus(input.cpus) ?? 2

    /**
     * 日均消耗：**只按模型导入的云网关算**。
     *
     * 平台给的 `usedInLastDay` 是账号级总额，里面混着用户手动开的开发机，
     * 拿它算「网关还能跑几天」会严重偏悲观（开发机 32 核一天就吃掉 768 核时）。
     * 这个面板问的是「网关能养多久」，所以口径必须统一到网关自己：
     *
     *   单台网关（2 核）跑满一天 = 2 × 24 = 48 核·时
     *   再乘以网关台数（通常 1 台）
     *
     * 用户想看账号总额可以看上面的「已用」，那是另一回事。
     */
    const gatewayCount = Math.max(1, Number(input.gatewayCount ?? 1))
    const estimatePerEnv = cpus * 24 * 3600
    const daily = estimatePerEnv * gatewayCount

    const daysLeft = daily > 0 ? remaining / daily : null
    const remainingHours = remaining / 3600

    let level = 'ample'
    // 不到 3 天用量就该收敛了；不到 1 天算临界。
    if (daysLeft !== null && daysLeft < 1) level = 'critical'
    else if (daysLeft !== null && daysLeft < 3) level = 'tight'
    else if (remaining <= 0) level = 'critical'

    /**
     * 并发上限：按**剩余额度能同时养几台**算，而不是写死 1 或 2。
     *
     * 一台一天吃 `cpus * 24` 核·时，所以能常年养住的天数 = 剩余 / 单台日均。
     * 但没人会想「刚好养 3 天」，所以按「至少能养 7 天」来定台数 ——
     * 低于这个数就不该再开新环境。
     */
    const perEnvHours = cpus * 24
    const affordable = perEnvHours > 0 ? Math.floor(remainingHours / (perEnvHours * 7)) : 0
    const maxEnvironments = level === 'critical' ? 1 : Math.max(1, Math.min(8, affordable))

    const daysText = daysLeft === null ? '?' : daysLeft.toFixed(1)
    const advice = level === 'critical'
      ? `开发额度只剩 ${remainingHours.toFixed(0)} 核·时（约 ${daysText} 天用量）。`
        + `建议：只保留云网关那一台（${cpus} 核），用完手动停；不要再开新环境。`
      : level === 'tight'
        ? `开发额度剩 ${remainingHours.toFixed(0)} 核·时（约 ${daysText} 天用量）。`
          + `建议：停掉非网关环境，只留一台 ${cpus} 核的；保持 keep 策略（不重建）。`
        : `开发额度充足（剩 ${remainingHours.toFixed(0)} 核·时，约 ${daysText} 天用量）。`
          + `按每台 ${cpus} 核算，可同时养 ${maxEnvironments} 台。`

    return {
      level,
      remainingHours,
      daysLeft,
      maxEnvironments,
      advice,
      /** 面板要显示「这个数字是按几核算的」，否则看不懂为什么是这个天数。 */
      cpus,
      dailyHours: daily / 3600,
      perEnvHours,
    }
  }

  /**
   * 读当月开发额度用量。
   *
   * `charge/quota` 给的是配额上限，`charge/volume` 给的是已用。两者都是
   * 按组织（slug）粒度，返回值里 `dev_in_sec` 的单位是**核·秒**。
   * @param {{ slug?: string }} [input]
   */
  async function readQuota(input = {}) {
    /**
     * 组织路径来源：显式传入 → 从网关仓库推导 → 账号的第一个组织。
     * 不能读 client().account（那是异步填的，这里只拿到空对象）。
     */
    let slug = asString(input.slug)
    if (slug === undefined) {
      const repo = routeRepositoryFromConfig() ?? cloudState.repo
      if (repo !== null && repo !== undefined && repo.includes('/')) slug = repo.split('/')[0]
    }
    if (slug === undefined) {
      try {
        const groups = await client().myGroups()
        const first = (groups.items ?? groups ?? [])[0]
        slug = asString(first?.path ?? first?.slug ?? first?.name)
      } catch { /* 落到下面的失败分支 */ }
    }
    if (slug === undefined) return { ok: false, reason: '拿不到组织路径' }
    try {
      const [quota, volume] = await Promise.all([
        client().call(`/${slug}/-/charge/quota`),
        client().call(`/${slug}/-/charge/volume`),
      ])
      return {
        ok: true,
        slug,
        devTotal: Number(quota.body?.dev_in_sec?.total ?? 0),
        devUsed: Number(volume.body?.dev_in_sec ?? 0),
        ciUsed: Number(volume.body?.ci_in_sec ?? 0),
        /**
         * 日均：把当月已用摊到「本月已过的天数」。
         *
         * 注意这是**账号级**的总额，包含用户开的所有环境（含手动开的开发机），
         * 不只是网关。面板上要如实说明这一点，否则「可撑天数」会显得比
         * 只用网关时紧 —— 用户会以为哪里算错了。
         */
        usedInLastDay: Number(volume.body?.dev_in_sec ?? 0) / Math.max(1, new Date().getDate()),
      }
    } catch (error) {
      return { ok: false, reason: message(error) }
    }
  }

  /**
   * 自动调配一次：读额度 → 判断档位 → 给出（或执行）处置。
   *
   * 默认 `apply: false` 只报告，因为「停掉环境」是有副作用的动作。但面板可以
   * 打开自动执行 —— 那才是「不用用户管」。
   * @param {{ apply?: boolean, slug?: string, repo?: string }} [input]
   */
  async function autopilot(input = {}) {
    const quota = await readQuota({ ...(asString(input.slug) === undefined ? {} : { slug: asString(input.slug) }) })
    if (quota.ok !== true) return { quota, plan: null, actions: [], note: `读额度失败：${quota.reason}` }

    /**
     * 按 **2 核 × 1 台网关** 估。
     *
     * 「还能撑几天」这个数字只对网关负责 —— 账号里手动开的开发机消耗不计入，
     * 否则一个 32 核的开发机跑一天，就会把网关的天数从 12 天压到 1 天，
     * 而实际上跟网关毫无关系。
     */
    const plan = planQuota({ devTotal: quota.devTotal, devUsed: quota.devUsed, cpus: 2, gatewayCount: 1 })
    const repo = asString(input.repo) ?? cloudState.repo ?? routeRepositoryFromConfig()

    // 当前活跃环境清单，标出哪些是网关、哪些可以收。
    let environments = []
    try {
      const list = await client().workspaces({ page: 1, pageSize: 100 })
      const gatewayRepo = routeRepositoryFromConfig()
      environments = (list.items ?? [])
        .filter((item) => String(item?.status ?? '') === 'running')
        .map((item) => ({
          repo: item.slug ?? null,
          sn: item.sn ?? null,
          gateway: item.slug === gatewayRepo,
          ageHours: Number((ageMs(item) / 3_600_000).toFixed(2)),
        }))
    } catch (error) {
      environments = [{ error: message(error) }]
    }

    const running = environments.filter((row) => row.error === undefined)
    const gatewayCount = running.filter((row) => row.gateway === true).length
    const actions = []
    if (running.length > plan.maxEnvironments) {
      // 优先停非网关的，且从最老的开始（那些多半是测试遗留）。
      const victims = running
        .filter((row) => row.gateway !== true)
        .sort((a, b) => b.ageHours - a.ageHours)
        .slice(0, Math.max(0, running.length - plan.maxEnvironments))
      for (const row of victims) {
        actions.push({
          action: 'stop',
          repo: row.repo,
          sn: row.sn,
          reason: `额度档位 ${plan.level}：并发上限 ${plan.maxEnvironments} 台，收起非网关环境`,
        })
        if (input.apply === true && row.repo !== null && row.sn !== null) {
          await client().stopBuild(row.repo, row.sn).catch(() => {})
        }
      }
    }

    return {
      quota,
      plan,
      repo,
      environments,
      gatewayCount,
      actions,
      applied: input.apply === true,
      note: actions.length === 0
        ? plan.advice
        : `${plan.advice} ${input.apply === true ? '已' : '将要'}停掉 ${actions.length} 台非网关环境。`,
    }
  }





  // ---------------------------------------------------------------- 续命

  /**
   * 续命闭环的本机一半：判断该不该重启，重启后把新地址接回配置。
   *
   * 这一条回答的正是「停掉再启动还能继续用吗」：能，因为新环境会把自己的地址
   * 写进 stage 日志。但**地址会变**（实测：重启后端口预览前缀会换一个），
   * 所以重启后必须把新地址写回 provider，否则 dsh 里那条路由
   * 指向一个已经失效的域名，表现就是「保活成功但模型全挂」。
   *
   * @param {{ repo?: string, restart?: boolean, gatewayPort?: number }} [input]
   */
  async function immortalCycle(input = {}) {
    const repo = requireRepo(input.repo ?? cloudState.repo ?? routeRepositoryFromConfig())
    const gatewayPort = asNumber(input.gatewayPort, DEFAULT_CLOUD_PORT)
    const list = await client().workspaces({ page: 1, pageSize: 50, slug: repo })
    const gatewayRepo = routeRepositoryFromConfig() ?? repo
    const current = (list.items ?? []).find((item) => String(item?.status ?? '') === 'running')
      ?? (list.items ?? [])[0]

    const lastRestartAt = cloudState.lastRestartAt ?? null
    const plan = planRestart({
      status: current?.status,
      create_time: current?.create_time,
      isGateway: repo === gatewayRepo,
      lastRestartAt,
    })

    // 计划说该重启，**或者**调用方显式要求（restart:true 用于手动验证闭环）。
    if (plan.restart !== true && input.restart !== true) {
      return { repo, plan, restarted: false, current: current === undefined ? null : { sn: current.sn, status: current.status } }
    }

    // 记下这次重启的时间，冷却期靠它生效（启动失败时不至于每 tick 重试）。
    cloudState.lastRestartAt = new Date().toISOString()

    // 停 → 起：停完要等它真的变成非 running，否则 start 会复用同一个环境、
    // 计时不重置（实测：对 running 环境调 start 返回的是同一个 sn）。
    const before = asString(current?.sn)
    if (before !== undefined) {
      await client().stopBuild(repo, before).catch(() => {})
      const deadline = Date.now() + 60_000
      while (Date.now() < deadline) {
        const now = await client().workspaces({ page: 1, pageSize: 50, slug: repo }).catch(() => ({ items: [] }))
        const still = (now.items ?? []).find((item) => item?.sn === before)
        if (still === undefined || String(still.status) !== 'running') break
        await new Promise((resolve) => setTimeout(resolve, 3_000))
      }
    }
    const started = await openEnvironment({ repo, branch: asString(current?.branch) ?? 'main' })
    const harvest = await harvestGatewayFromLogs({
      repo,
      ...(asString(started.sn) === undefined ? {} : { sn: asString(started.sn) }),
      waitMs: 300_000,
    })
    if (!harvest.ok) {
      return { repo, plan, restarted: true, started, harvest, rewired: false, reason: `重启了，但没能取回新地址：${harvest.reason}` }
    }

    // 关键一步：把新地址写回 provider，否则旧 baseURL 指向已失效的域名。
    /**
     * 续命时**必须保留默认模型指向**。
     *
     * 早先这里写 `makeDefault: false`，理由是「重启不该动用户的默认选择」。
     * 但 `writeProfilePatch` 的工作方式是先摘掉 `agent-default-model` 再按需写回，
     * 于是 `false` 的净效果是**把它删了** —— 实测：一次续命之后，profile patch
     * 里既没有 agent-default-model，overlay 里也没有，dsh 回落到内置的
     * deepseek-official，直接 `MISSING_CREDENTIAL`。
     *
     * 所以这里要显式把它指回本路由：续命的目的就是让模型继续可用，
     * 「保持原样」在这里等于「让默认模型消失」。
     */
    const rewired = await wireCloudProvider({
      repo,
      baseURL: harvest.url,
      key: harvest.key ?? '',
      models: harvest.models,
      route: normalizeProviderRoute(input.route).route,
      makeDefault: true,
    })
    cloudState = {
      ...cloudState,
      at: new Date().toISOString(),
      ready: true,
      repo,
      baseURL: harvest.url,
      apiKeyEnv: CLOUD_KEY_REF,
      models: harvest.models,
      port: harvest.port ?? gatewayPort,
    }
    void rememberCloudStateSnapshot()
    return {
      repo,
      plan,
      restarted: true,
      previous: before ?? null,
      sn: harvest.sn,
      url: harvest.url,
      rewired: rewired.written === true || rewired.overridden === true,
      provider: rewired,
      note: '新环境已就绪，provider 已指向新地址。旧环境的端口预览域名已失效——这是它的正常行为。',
    }
  }

  // ---------------------------------------------------------------- 保活

  /**
   * 全部运行中环境的保活体检。
   *
   * 数据来自 `workspace/list`，逐条算出：已运行多久、距 18 小时上限还剩多久、
   * 下一次凌晨强制回收在几点、以及它是不是云网关的承载环境（那个最不能断）。
   *
   * `probe: true` 时再**真打一次**每个环境的端口预览域名 —— 这是唯一能证明
   * 「心跳目标可达」的方式。不可达就直接指出来，而不是让界面显示一个看似
   * 正常的倒计时。
   * @param {{ probe?: boolean, port?: number, repo?: string }} [input]
   */
  async function keepaliveStatus(input = {}) {
    const cnb = client()
    const list = await cnb.workspaces({ page: 1, pageSize: 100, slug: asString(input.repo) })
    // 云网关承载仓库：它断了，模型就全断，所以要单独标出来。
    // 以**磁盘配置**为准 —— 进程重载后 cloudState 是空的，而配置仍然有效。
    const routeRepo = guardedGateway()
    const summary = inspectAll(list.items, { gatewayPort: asNumber(input.port, DEFAULT_CLOUD_PORT), routeRepo })
    if (input.probe === true) {
      for (const row of summary.rows) {
        if (row.status !== 'running') continue
        const target = row.previewUrl
        if (target === null) continue
        try {
          const response = await fetch(`${target}/health`, { signal: AbortSignal.timeout(12_000) })
          row.heartbeat.reachable = true
          row.heartbeat.status = response.status
          /**
           * 「到达」与「服务正常」是两件事，不能混为一谈。
           *
           * 心跳只需要「请求经 CNB 网关进了环境」——401（要鉴权）、404（该端口没
           * 这个路由）、500（端口后面没服务）都证明连接确实打进了容器，属于
           * **有效心跳**。只有连不上（fetch 抛错）才说明目标不可达。
           *
           * 实测：非网关环境探 3080 多半返回 500/404，因为它们跑的不是 DSH Web。
           * 把这些说成「心跳失败」会让用户去修一个根本不存在的问题。
           */
          row.heartbeat.note = response.status < 500
            ? `请求已到达环境（HTTP ${response.status}），属于有效心跳。`
            : `请求已到达环境（HTTP ${response.status}：这个端口后面没有服务），连接本身有效，心跳成立。`
        } catch (error) {
          row.heartbeat.reachable = false
          row.heartbeat.note = `打不通：${message(error)}。心跳无效，环境会按空闲规则被回收。`
        }
      }
    }
    return {
      ...summary, watched: syncState.watched, selected: (await readWatchList()) ?? [],
      gatewayRepo: routeRepo, recovery: syncState.gateway ?? null, lastError: syncState.lastError,
      intervalMs: SYNC_INTERVAL_MS, lastCheck: syncState.lastRun?.at ?? null,
    }
  }

  /**
   * 生成外部心跳配置，或直接写进当前仓库的 `.cnb.yml`。
   *
   * 默认只**返回片段**：改别人的 `.cnb.yml` 是破坏性操作，不该在用户没明确
   * 要求时发生。传 `apply: true` 才通过内联构建真的写进去。
   * @param {{ repo?: string, port?: number, intervalMinutes?: number, apply?: boolean, image?: string }} [input]
   */
  async function keepaliveSetup(input = {}) {
    const repo = requireRepo(input.repo ?? cloudState.repo)
    const port = asNumber(input.port, DEFAULT_CLOUD_PORT)
    const snippet = heartbeatConfig({
      repo,
      port,
      intervalMinutes: asNumber(input.intervalMinutes, 5),
      ...(asString(input.image) === undefined ? {} : { image: asString(input.image) }),
    })
    if (input.apply !== true) {
      return {
        repo,
        cron: snippet.cron,
        applied: false,
        yml: snippet.yml,
        note: '这是可以并入该仓库 .cnb.yml 的片段。传 apply: true 由插件直接写入（会覆盖 .cnb.yml 里已有的 crontab 段，请先确认）。',
      }
    }
    // 真写：走内联构建的 checkout，与本插件写脚手架是同一条路径。
    // 同样合并而非覆盖。
    const existingSetup = await readRepoText({ repo, path: '.cnb.yml' })
    const mergedSetup = mergeCrontab(existingSetup, snippet.yml)
    const wrote = await writeFilesThroughBuild({
      repo,
      files: [{ path: '.cnb.yml', content: mergedSetup }],
      message: 'chore(dsh-cnb): add keep-alive heartbeat',
    })
    return { repo, cron: snippet.cron, applied: wrote.status === 'success', yml: snippet.yml, build: { sn: wrote.sn, status: wrote.status } }
  }

  /**
   * 给某个环境续命一次：从**本机**向它的端口预览域名发一个请求。
   *
   * 这只是立刻打一次，不等于持续保活 —— 真正要长期活着得有外部定时任务
   * （`keepaliveSetup` 生成的那段）。这里的作用是：用户点一下，能马上确认
   * 「这个地址是通的、请求确实进了环境」，同时顺手把当下这一轮活跃补上。
   * @param {{ repo: string, sn?: string, port?: number }} input
   */
  async function keepalivePing(input) {
    const repo = requireRepo(input.repo)
    const list = await client().workspaces({ page: 1, pageSize: 50, slug: repo })
    const target = input.sn === undefined
      ? list.items.find((item) => String(item?.status ?? '') === 'running')
      : list.items.find((item) => item?.sn === input.sn)
    if (target === undefined) throw new CnbError(`${repo} 没有找到${input.sn === undefined ? '运行中' : ` sn=${input.sn}`}的环境`)
    const port = asNumber(input.port, DEFAULT_CLOUD_PORT)
    const url = typeof target.business_id === 'string' && target.business_id !== ''
      ? `https://${target.business_id}-${port}.cnb.run/health`
      : null
    if (url === null) throw new CnbError('这个环境没有 business_id，拿不到端口预览域名')
    const started = Date.now()
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(15_000) })
      await response.text().catch(() => '')
      const row = inspectWorkspace(target, { gatewayPort: port })
      return {
        repo,
        sn: target.sn,
        url,
        ok: true,
        status: response.status,
        ms: Date.now() - started,
        note: '请求已到达环境；这一轮活跃已被记录。持续保活仍需要外部定时任务。',
        workspace: { ageHours: row.ageHours, remainingHours: row.remainingHours, expiresAt: row.expiresAt },
      }
    } catch (error) {
      return {
        repo,
        sn: target.sn,
        url,
        ok: false,
        ms: Date.now() - started,
        note: `打不通：${message(error)}`,
      }
    }
  }

  // --------------------------------------------------------------- validation

  /** @param {unknown} value @param {string} label */
  function requireSlug(value, label) {
    const slug = asString(value)
    if (slug === undefined) throw new CnbError(`缺少${label}`)
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(slug)) throw new CnbError(`${label}格式不合法：${slug}`)
    return slug
  }

  /** @param {unknown} value */
  function requireRepoName(value) {
    const name = asString(value)
    if (name === undefined) throw new CnbError('缺少仓库名')
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(name)) throw new CnbError(`仓库名格式不合法：${name}`)
    return name
  }

  /** @param {unknown} value */
  function requireRepo(value) {
    const repo = asString(value)
    if (repo === undefined) throw new CnbError('缺少仓库路径，例如 group/name')
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(repo)) {
      throw new CnbError(`仓库路径格式不合法：${repo}`)
    }
    return repo
  }

  function currentMonth() {
    const now = new Date()
    return `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}`
  }

  // --------------------------------------------------------------- operations

  // ------------------------------------------------------- 模型导入设置

  /**
   * Host-side credential service getter used by the model-import layer.
   * Returns undefined instead of waiting when credentials is not mounted
   * (headless/desktop startup race), so the file/credentials fallback order
   * in model-import.js decides where settings land.
   */
  async function modelImportCredentialOptions() {
    let credentials = ctx.get('credentials')
    if (credentials === undefined) {
      credentials = await credentialsService({ timeoutMs: 5_000 }).catch(() => undefined)
    }
    return { credentials, home: harnessHome() }
  }

  async function readModelImportSettingsSafe() {
    const options = await modelImportCredentialOptions()
    return readModelImportSettings(options)
  }

  // ------------------------------------------------------- UI 状态持久化

  /**
   * 面板 UI 状态持久化：`$DSH_HOME/dsh-cnb/ui-state.json`，按 CNB 账号分桶。
   * 只存界面偏好（当前页签、搜索词、筛选、选中项、草稿、NPC 表单），
   * 不存令牌/密钥/密码，也不存 busy/error/result 这类瞬时状态。
   */
  function uiStateFile() {
    const home = harnessHome()
    return home === undefined ? null : joinPath(home, 'dsh-cnb', 'ui-state.json')
  }

  function readUiStateDoc() {
    const file = uiStateFile()
    if (file === null || !existsSync(file)) return { version: 1, accounts: {} }
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8'))
      if (parsed && typeof parsed === 'object' && parsed.version === 1 && parsed.accounts && typeof parsed.accounts === 'object') {
        return parsed
      }
    } catch {
      // 坏文件当空；不要因为一行 JSON 让页面打不开。
    }
    return { version: 1, accounts: {} }
  }

  function writeUiStateDoc(doc) {
    const file = uiStateFile()
    if (file === null) return false
    try {
      mkdirSync(dirnamePath(file), { recursive: true, mode: 0o700 })
      const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`
      writeFileSync(tmp, `${JSON.stringify(doc, null, 2)}\n`, { mode: 0o600 })
      renameSync(tmp, file)
      return true
    } catch {
      try {
        writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`, { mode: 0o600 })
        return true
      } catch {
        return false
      }
    }
  }

  async function uiOwnerKey() {
    try {
      const id = await currentAccountId()
      if (typeof id === 'string' && id !== '') return id
    } catch {
      // ignore
    }
    return 'anonymous'
  }

  async function uiStateGetOp() {
    const owner = await uiOwnerKey()
    const doc = readUiStateDoc()
    const state = doc.accounts[owner] && typeof doc.accounts[owner] === 'object' ? doc.accounts[owner] : {}
    return { state, owner, file: uiStateFile() }
  }

  async function uiStateSetOp(input = {}) {
    const owner = await uiOwnerKey()
    const incoming = input?.state
    if (incoming === null || typeof incoming !== 'object' || Array.isArray(incoming)) {
      throw new CnbError('ui.state.set 需要 state 对象')
    }
    const serialized = JSON.stringify(incoming)
    if (serialized.length > 128 * 1024) throw new CnbError('UI 状态过大（上限 128KB）')
    // 防御性剥离疑似凭据字段，UI 状态里永远不该有秘密。
    const secretKey = /token|secret|password|passwd|apiKey/i
    const sanitize = (value) => {
      if (Array.isArray(value)) return value.map(sanitize)
      if (value && typeof value === 'object') {
        const out = {}
        for (const [key, item] of Object.entries(value)) {
          if (secretKey.test(key)) continue
          out[key] = sanitize(item)
        }
        return out
      }
      return value
    }
    const safe = sanitize(JSON.parse(serialized))
    const doc = readUiStateDoc()
    // 按 key 合并，保留其它页签已保存的状态；空值（null/''/undefined）表示清掉该 key。
    const previous = doc.accounts[owner] && typeof doc.accounts[owner] === 'object' ? doc.accounts[owner] : {}
    const merged = typeof input.key === 'string' && input.key !== ''
      ? { ...previous, [input.key]: safe.value ?? null }
      : { ...previous, ...safe }
    doc.accounts[owner] = merged
    doc.updatedAt = new Date().toISOString()
    const written = writeUiStateDoc(doc)
    return { ok: true, written, owner, file: uiStateFile(), state: merged }
  }

  // ---------------------------------------------------------- NPC 任务（无 Issue）

  async function npcCurrentOwner() {
    try {
      return await currentAccountId()
    } catch {
      return null
    }
  }

  function npcTaskBelongsTo(record, owner) {
    if (record === null || record === undefined) return false
    if (owner === null || owner === undefined) return true
    return record.owner === undefined || record.owner === null || record.owner === owner
  }

  async function npcStageLog(repo, sn, pipelineId, stageId, cnb) {
    const body = await cnb.buildStageLog(repo, sn, pipelineId || `${sn}-001`, stageId)
    const content = body?.content ?? body?.lines ?? body?.data?.content ?? body
    const lines = stripNpcLogLines(content)
    const stageError = asString(body?.error) ?? null
    return { lines, stageError, stageId, state: body?.status, output: tailOutput(lines, 80, 16000) }
  }

  function npcLogStages(stages, status) {
    const named = stages.find(stage => /\bnpc\b|workbuddy|codebuddy/i.test(stage.name))
    const failed = stages.find(stage => stage.state === 'error')
    const running = stages.find(stage => stage.state === 'running')
    const first = stages.find(stage => /^stage-\d+$/i.test(stage.id) && stage.state !== 'skipped')
    const primary = named?.id ?? first?.id ?? 'stage-0'
    // 在准备阶段仅报告阶段状态。准备失败时仍读取错误原因。
    if (running?.id === 'prepare' && status === 'running') return []
    return [...new Set([primary, failed?.id, named && first?.id].filter(Boolean))]
  }

  /** 生成人类可读的中文结果摘要（没有最终回复时也能说清做了什么）。 */
  function npcResultSummary(parsed, status, error) {
    if (status === 'failed') return error ? `任务失败：${error}` : '任务失败，NPC 没有正常完成'
    if (status === 'canceled') return '任务已取消'
    const parts = []
    if (parsed.turnCount > 0) parts.push(`NPC 共执行 ${parsed.turnCount} 轮`)
    if (parsed.commands.length > 0) {
      const actions = [...new Set(parsed.commands.map((item) => item.description))]
      parts.push(`执行 ${parsed.commands.length} 条命令（${actions.join('；')}）`)
    }
    const firstLineOf = (text) => String(text ?? '').split('\n').map((line) => line.trim()).find((line) => line !== '') ?? ''
    const replyLine = firstLineOf(parsed.reply)
    const draftLine = firstLineOf(parsed.draft)
    if (replyLine !== '') parts.push(`最终回复：${replyLine.slice(0, 80)}${replyLine.length > 80 ? '…' : ''}`)
    else if (draftLine !== '') parts.push(`回复中：${draftLine.slice(0, 80)}${draftLine.length > 80 ? '…' : ''}`)
    else if (status === 'succeeded') parts.push('任务已结束，但没有拿到最终回复')
    return parts.length > 0 ? parts.join('；') : null
  }

  /**
   * 解析 NPC 执行阶段日志，并把中文进度消息、命令列表与最终回复写进 result。
   * 终态任务也会重新解析（仅当已有 parsedAt 且阶段未变化时跳过），
   * 这样旧版本只存了 End 阶段清理日志的记录能补回 NPC 最终回复。
   */
  async function npcAttachConversation(next, log) {
    const stageId = log?.stageId ?? null
    const parsed = parseNpcStageLog(log?.lines ?? [])
    const prev = next.result && typeof next.result === 'object' ? next.result : {}
    const status = next.status
    const stageError = log?.stageError ?? null
    const reply = parsed.reply || prev.reply || null
    const draft = reply ? null : parsed.draft || (!log?.output ? prev.draft : null) || null
    const summary = reply && !parsed.reply ? prev.summary : npcResultSummary(parsed, status, stageError ?? asString(next.error))
    const messages = parsed.messages.slice()
    if (status === 'succeeded' && reply !== null) {
      messages.push({
        kind: 'reply',
        turn: parsed.turnCount > 0 ? parsed.turnCount : undefined,
        text: reply,
      })
    }
    const replyNote = status === 'succeeded' && reply === null
      ? (draft !== null
        ? '任务已结束，NPC 还在输出但日志里拿到的回复不完整；下方「原始日志」可看全文。'
        : '任务已结束，但日志里没有找到 NPC 的最终回复；可能是 NPC 只执行了操作没有输出文字，或日志尚未写完，稍后刷新重试。')
      : null
    next.result = {
      ...prev,
      summary: summary ?? prev.summary ?? null,
      output: log?.output || prev.output || '',
      error: stageError ?? prev.error ?? null,
      buildLogUrl: next.buildUrl ?? prev.buildLogUrl ?? null,
      reply,
      replyNote,
      draft,
      messages: messages.length > 0 ? messages : (Array.isArray(prev.messages) ? prev.messages : []),
      commands: parsed.commands.length > 0 ? parsed.commands : (Array.isArray(prev.commands) ? prev.commands : []),
      turns: parsed.turnCount > 0 ? parsed.turnCount : (typeof prev.turns === 'number' ? prev.turns : 0),
      parsedAt: new Date().toISOString(),
      logStageId: stageId,
      parserVersion: NPC_PARSER_VERSION,
    }
    if (stageError !== null && !asString(next.error)) next.error = stageError
    return next
  }

  function npcTaskIsTerminal(record) {
    return ['succeeded', 'failed', 'canceled'].includes(record?.status)
  }

  /** 终态任务是否已经带着新的解析结果（不需要再打日志接口）。 */
  function npcRecordParsed(record) {
    const result = record?.result
    if (result === null || typeof result !== 'object') return false
    if (typeof result.parsedAt !== 'string' || result.parsedAt === '') return false
    // 解析规则升级过（动作文案、命令识别等）：旧版本解析出来的记录要重新解析一遍。
    if (Number(result.parserVersion ?? 0) < NPC_PARSER_VERSION) return false
    if (record.status === 'failed') return record.failureConfirmed === true
    if (record.status === 'canceled') return true
    if (asString(result.reply)) return true
    // 任务结束后日志仍可能在写入。只自动补查最近两分钟内结束的任务。
    const finished = Date.parse(record.finishedAt)
    return Date.now() - finished >= 120_000 || Date.now() - Date.parse(result.parsedAt) < 4000
  }

  async function readNpcBuild(record, cnb) {
    const { repo, sn } = record
    let next
    let pollError
    try {
      const body = await cnb.buildStatus(repo, sn)
      if (body) next = applyNpcStatus(record, body)
      else pollError = '平台暂未返回构建状态'
    } catch (error) {
      pollError = message(error)
    }

    // 空流水线的 error 可能只是刚派单时构建尚未登记。只核对同一构建号。
    if (!next || next.status === 'failed' || next.status === 'unknown') {
      const logs = await cnb.buildLogs(repo, { page: 1, pageSize: 30 }).catch(() => null)
      const listed = logs?.items?.find(item => item.sn === sn)
      if (listed?.status) {
        const listedStatus = normalizeTaskStatus(listed.status)
        if (listedStatus !== 'unknown' && (!next || listedStatus !== 'failed')) {
          next = applyNpcStatus(record, { status: listed.status, stages: next?.stages ?? [] })
          next.buildUrl = listed.buildLogUrl ?? record.buildUrl
        }
      }
    }

    if (!next) {
      if (record.status !== 'failed' || record.failureConfirmed) return { ...record, pollError }
      return { ...record, status: 'unknown', finishedAt: null, pollError }
    }
    if (['succeeded', 'canceled'].includes(record.status) && next.status !== record.status) return { ...record }
    next.failureSince = null
    next.failureConfirmed = false
    if (next.status === 'failed') {
      const failedStage = next.stages.some(stage => stage.state === 'error')
      const since = record.failureSince ?? Date.now()
      if (!failedStage && !record.failureConfirmed && Date.now() - since < 15000) {
        return {
          ...record, failureSince: since, finishedAt: null, error: null,
          status: record.status === 'running' ? 'running' : 'unknown',
          pollError: '构建状态待确认，正在重新核对 CNB 流水线',
        }
      }
      next.failureConfirmed = true
    }
    return next
  }

  async function refreshNpcTaskRecord(record, cnb = client(), force = false) {
    if (record === null || typeof record !== 'object') return record
    if (!force && npcTaskIsTerminal(record) && npcRecordParsed(record)) return record
    if (typeof record.sn !== 'string' || record.sn === '' || typeof record.repo !== 'string' || record.repo === '') {
      return record
    }
    const next = await readNpcBuild(record, cnb)
    const candidates = npcLogStages(next.stages ?? [], next.status)
    let log = null
    let logError = null
    for (const id of candidates) {
      try {
        const fetched = await npcStageLog(next.repo, next.sn, next.pipelineId, id, cnb)
        if (!log || fetched.output || fetched.stageError) log = fetched
        if (fetched.output || fetched.stageError) break
      } catch (error) {
        logError = message(error)
      }
    }
    // 阶段日志可能先于状态接口更新，运行中的 NPC 不能被早到的失败信号终止。
    if (log && normalizeTaskStatus(log.state) === 'running' && !['succeeded', 'canceled'].includes(next.status)) {
      next.status = 'running'
      next.finishedAt = null
      next.error = null
      next.failureSince = null
      next.failureConfirmed = false
      next.pollError = null
      next.stages = next.stages.map(stage => stage.id === log.stageId ? { ...stage, state: 'running' } : stage)
      next.currentStage = next.stages.find(stage => stage.id === log.stageId) ?? null
      next.percent = computeNpcPercent(next.stages, next.status)
    }
    if (record.status === 'failed' && next.status !== 'failed') {
      next.error = null
      next.result = { ...record.result, summary: null, error: null, replyNote: null }
    }
    if (logError && !log?.output && !log?.stageError && !next.pollError) {
      next.pollError = '读取执行日志失败：' + logError
    }
    // 运行中：日志可能只有几行，仍解析出当前进度消息；若解析不到任何内容保留原值。
    if (log !== null) {
      await npcAttachConversation(next, log)
    } else if (!npcTaskIsTerminal(next)) {
      const prev = next.result && typeof next.result === 'object' ? next.result : {}
      next.result = {
        ...prev,
        summary: prev.summary ?? `正在${describeNpcStage(next.currentStage?.id ?? 'stage-0', next.currentStage?.name)}…`,
        buildLogUrl: next.buildUrl ?? prev.buildLogUrl ?? null,
      }
    } else {
      // 终态但日志接口失败：保留已有输出，并给出中文说明。
      const prev = next.result && typeof next.result === 'object' ? next.result : {}
      if (prev.reply === undefined || prev.reply === null) {
        next.result = {
          ...prev,
          reply: prev.reply ?? null,
          replyNote: prev.replyNote ?? '暂时读不到 NPC 的最终回复（日志接口可能尚未就绪），稍后再刷新重试。',
          summary: next.status === 'succeeded'
            ? '任务已结束，但暂时读不到 NPC 的执行日志，无法解析最终回复。'
            : (npcResultSummary(parseNpcStageLog([]), next.status, asString(next.error)) ?? prev.summary ?? null),
        }
      }
    }
    return next
  }

  async function npcDispatchOp(input = {}, cnb = client(), pinnedOwner) {
    const repo = requireRepo(input.repo)
    const rawNpc = asString(input.npc) ?? asString(input.npcSlug && input.npcRole ? `@${input.npcSlug}(${input.npcRole})` : input.npcSlug ? `@${input.npcSlug}` : undefined)
    if (rawNpc === undefined) throw new CnbError('需要选择要触发的 NPC')
    const npc = rawNpc.startsWith('@') ? rawNpc : `@${rawNpc}`
    const prompt = asString(input.prompt)
    if (prompt === undefined) throw new CnbError('需要任务要求（prompt），不再通过 Issue 派活')
    const branch = asString(input.branch)
    const title = asString(input.title) ?? `NPC · ${npc}`
    const started = await cnb.startNpc(repo, {
      npc,
      // 在用户原话后追加一句输出要求：NPC 的最终回答会从 stage-0 日志解析出来，
      // 作为「结果回复」展示在面板里，所以要求它把结论直接写在回答里。
      userPrompt: input.octop === true
        ? `${prompt}\n只输出所需正文或工具 JSON，正文前后各单独写一行 DSH_NPC_REPLY_BEGIN 和 DSH_NPC_REPLY_END。`
        : `${prompt}\n\n请在最终回复中说明完成情况、主要结果和验证情况，中文问题用中文回答。最终回复正文前后各单独写一行 DSH_NPC_REPLY_BEGIN 和 DSH_NPC_REPLY_END。`,
      ...(branch === undefined ? {} : { branch }),
      title,
      sync: false,
    })
    if (started?.success === false) throw new CnbError(started?.message ?? 'NPC 任务触发失败', { body: started })
    const sn = asString(started?.sn)
    if (sn === undefined) throw new CnbError(started?.message ?? '平台没有返回构建号', { body: started })
    const owner = pinnedOwner ?? await npcCurrentOwner()
    const buildUrl = asString(started?.buildLogUrl) ?? `https://cnb.cool/${repo}/-/build/logs/${sn}`
    const record = npcTaskStore.create({
      owner,
      repo,
      npc,
      npcSlug: asString(input.npcSlug) ?? (npc.replace(/^@/, '').replace(/\([^)]*\)$/, '')),
      npcRole: asString(input.npcRole) ?? (() => {
        const match = /\(([^)]+)\)$/.exec(npc)
        return match === null ? '' : match[1]
      })(),
      prompt,
      title,
      branch: branch ?? '',
      sn,
      buildUrl,
      status: 'queued',
      percent: 0,
      stages: [],
      currentStage: null,
      result: {
        summary: null,
        output: '',
        error: null,
        buildLogUrl: buildUrl,
        pr: null,
        commits: null,
        reply: null,
        replyNote: null,
        draft: null,
        messages: [],
        commands: [],
        turns: 0,
        parsedAt: null,
        logStageId: null,
        parserVersion: 0,
      },
      error: null,
      pollError: null,
    })
    const view = taskView(record)
    return { accepted: true, id: record.id, ...view, task: view }
  }

  async function npcTasksOp(input = {}) {
    const owner = await npcCurrentOwner()
    const all = npcTaskStore.list({
      owner,
      ...(asString(input.repo) === undefined ? {} : { repo: asString(input.repo) }),
      ...(input.activeOnly === true ? { activeOnly: true } : {}),
    })
    let items = all
    if (input.refresh !== false) {
      const limit = Math.max(1, Math.min(8, asNumber(input.limit, 8)))
      const selected = items.find(item => item.id === input.selectedId)
      const active = items.filter(item => !npcTaskIsTerminal(item))
      const stale = items.filter(item => npcTaskIsTerminal(item) && !npcRecordParsed(item))
      const targets = [...new Set([...(selected && input.force ? [selected] : []), ...active, ...stale])]
      if (selected && targets.includes(selected)) {
        targets.splice(targets.indexOf(selected), 1)
        targets.unshift(selected)
      }
      await Promise.all(targets.slice(0, limit).map(async record => {
        let next
        try {
          next = await refreshNpcTaskRecord(record, client(), input.force === true && record === selected)
        } catch (error) {
          next = { pollError: message(error) }
        }
        if (next !== record) npcTaskStore.update(record.id, next, record)
      }))
      items = npcTaskStore.list({
        owner,
        ...(asString(input.repo) === undefined ? {} : { repo: asString(input.repo) }),
        ...(input.activeOnly === true ? { activeOnly: true } : {}),
      })
    }
    return {
      total: items.length,
      items: items.map(taskView),
      at: new Date().toISOString(),
    }
  }

  async function npcProgressOp(input = {}) {
    const owner = await npcCurrentOwner()
    const id = asString(input.id)
    let record = null
    if (id !== undefined) {
      record = npcTaskStore.get(id)
      if (record === null) throw new CnbError(`没有这个 NPC 任务：${id}`)
      if (!npcTaskBelongsTo(record, owner)) throw new CnbError('这个 NPC 任务属于其他账号')
    } else {
      const repo = asString(input.repo)
      const sn = asString(input.sn)
      if (repo === undefined || sn === undefined) throw new CnbError('需要任务 id 或 repo + sn')
      record = npcTaskStore.list({ owner, repo }).find((item) => String(item.sn) === String(sn)) ?? null
      if (record === null) throw new CnbError(`没有找到 ${repo}#${sn} 的 NPC 任务`)
    }
    const next = await refreshNpcTaskRecord(record, client(), input.force === true)
    const saved = npcTaskStore.update(record.id, next, record) ?? next
    const view = taskView(saved)
    return { ...view, task: view }
  }

  async function npcCancelOp(input = {}, cnb = client()) {
    const owner = await npcCurrentOwner()
    const id = asString(input.id)
    if (id === undefined) throw new CnbError('需要任务 id')
    const record = npcTaskStore.get(id)
    if (record === null) throw new CnbError(`没有这个 NPC 任务：${id}`)
    if (!npcTaskBelongsTo(record, owner)) throw new CnbError('这个 NPC 任务属于其他账号')
    if (['succeeded', 'failed', 'canceled'].includes(record.status)) {
      return { ok: true, ...taskView(record), task: taskView(record) }
    }
    if (typeof record.sn === 'string' && record.sn !== '') {
      try {
        await cnb.stopBuild(record.repo, record.sn)
      } catch (error) {
        // 取消时可能恰好已经完成，先核对平台状态。
        const text = message(error)
        if (!/STOP_FAIL_WRONG_STATUS|422|already|结束/i.test(text)) throw error
        const current = await refreshNpcTaskRecord(record, cnb, true)
        if (!npcTaskIsTerminal(current)) throw error
        const view = taskView(npcTaskStore.update(record.id, current) ?? current)
        return { ok: true, ...view, task: view }
      }
    }
    const next = {
      ...record,
      status: 'canceled',
      percent: typeof record.percent === 'number' ? record.percent : 0,
      finishedAt: record.finishedAt ?? new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }
    const saved = npcTaskStore.update(record.id, next) ?? next
    return { ok: true, ...taskView(saved), task: taskView(saved) }
  }

  async function npcRemoveOp(input = {}) {
    const owner = await npcCurrentOwner()
    const id = asString(input.id)
    if (id === undefined) throw new CnbError('需要任务 id')
    const record = npcTaskStore.get(id)
    if (record === null) return { ok: true, removed: false }
    if (!npcTaskBelongsTo(record, owner)) throw new CnbError('这个 NPC 任务属于其他账号')
    return { ok: true, removed: npcTaskStore.remove(id) }
  }

  const vpn = createOpenRung()
  ctx.effect(() => () => vpn.stop().catch(() => {}), 'dsh-cnb: disconnect OpenRung')

  async function vpnTarget(input) {
    const { api: cnb, owner } = await accountContext()
    if (input.owner !== owner) throw new CnbError('账号已变化，请刷新仓库列表')
    const repo = asString(input.repo)
    if (!repo || !/^[\w-][\w.-]*(?:\/[\w-][\w.-]*)+$/.test(repo)) throw new CnbError('仓库路径不合法')
    async function readTarget(api) {
      const names = (await api.branches(repo)).map(item => item.name).filter(Boolean)
      const branch = asString(input.branch) ?? ['main', 'master'].find(name => names.includes(name)) ?? names[0] ?? 'main'
      if (names.length && !names.includes(branch)) throw new CnbError('仓库没有此分支，请检查分支名')
      const source = await readVpnSource(api, repo, branch)
      return { repo, branch, source, cnb: api, info: inspectVpn(source) }
    }
    try { return await readTarget(cnb) } catch (error) {
      // Secret repositories require the same account's interactive web session.
      if (Number(error.errcode) !== 7 || !await cnb.sessionSource?.()) throw error
      return readTarget(new CnbApi({ token: () => '', session: cnb.sessionSource,
        api: webOrigin, web: webOrigin, timeoutMs: requestTimeoutMs }))
    }
  }

  async function runVpnTrial(input) {
    if (input.confirm !== true) throw new CnbError('请确认运行临时联网测试')
    const { repo, branch, cnb } = await vpnTarget(input)
    const config = vpnTrial(input.country)
    const { sn } = await cnb.startBuildWithConfig(repo, { branch, config, title: 'DSH OpenRung · 临时联网测试' })
    if (!sn) throw new CnbError('CNB 未返回测试构建号')
    const result = await waitForBuild(repo, sn, { timeoutMs: 300_000 }, cnb)
    const body = await cnb.buildStageLog(repo, sn, sn + '-001', 'stage-0')
    const lines = (Array.isArray(body.content) ? body.content : []).map(line =>
      String(line).replace(/\x1b\[[0-9;]*m/g, '').trim())
    const has = key => lines.some(line => line.endsWith('DSH_VPN_' + key) && !line.includes('echo '))
    const http = has('HTTP_OK')
    const socks = has('SOCKS_OK')
    const ok = result.status === 'success' && http && socks
    const reason = ok ? 'HTTP 和 SOCKS5 测试通过'
      : has('SOCKS_FAILED') ? 'HTTP 通过，SOCKS5 验证失败'
      : has('HTTP_FAILED') ? '已连接中继，HTTPS 验证失败'
      : has('REFUSED') ? '中继网络不可达或连接被拒绝'
      : has('TLS_FAILED') ? '中继握手失败'
      : has('INSTALL_OK') ? '中继连接未完成，请更换地区或稍后重试'
      : has('DOWNLOAD') ? '客户端未能下载或校验'
      : '构建未完成验证 · ' + result.status
    return { ok, http, socks, reason, sn, branch }
  }

  // Assistant configuration covers both the workspace and Octop. A generic
  // repository edit would leave their settings and the stored digest out of sync.
  function planRepoVpn(source, enabled, country) {
    if (source?.startsWith('# Managed by DSH Assistant')) {
      throw new CnbError('助理专用仓库，请在「助理 → 自定义 → OpenRung 代理」中设置工作区和 Octop。')
    }
    return planVpn(source, enabled, country)
  }

  async function vpnApply(input) {
    const { repo, branch, source, cnb, info } = await vpnTarget(input)
    if (input.confirm !== true || input.revision !== info.revision || input.branch !== branch) {
      throw new CnbError('配置有变化，请重新检查分支和文件')
    }
    const plan = planRepoVpn(source, input.enabled, input.country)
    if (plan.repairLine && input.repairLine !== plan.repairLine) throw new CnbError('请核对 YAML 调整后再提交')
    const config = buildVpnChange(source, plan, branch)
    const { sn } = await cnb.startBuildWithConfig(repo, { branch, config, title: 'DSH OpenRung' })
    if (!sn) throw new CnbError('CNB 未返回构建号')
    const result = await waitForBuild(repo, sn, { timeoutMs: 180_000 }, cnb)
    if (result.status !== 'success') throw new CnbError('写入未确认 · ' + result.status + ' · ' + sn)
    const after = await readVpnSource(cnb, repo, branch)
    if (after !== plan.output) throw new CnbError('构建结束，分支内容尚未通过校验，请重新检查 · ' + sn)
    return { ...inspectVpn(after), branch, sn }
  }

  /**
   * One operation table so the HTTP panel and the agent tools cannot drift.
   * Every entry takes a plain JSON argument object and returns JSON.
   */
  const operations = {
    ...assistant.operations,
    'vpn.status': () => vpn.status(),
    'vpn.flags': () => JSON.parse(readFileSync(new URL('../vendor/country-flags/flags.json', import.meta.url), 'utf8')),
    'vpn.countries': () => sampleCountries(),
    'vpn.connect': (input) => vpn.connect(input),
    'vpn.verify': (input) => vpn.retry(input?.repair === true),
    'vpn.exitIp': () => vpn.exitIp(),
    'vpn.trial': (input) => {
      const job = startJob('vpn-test')
      runVpnTrial(input).then(result => finishJob(job, result), err => failJob(job, err))
      return { job }
    },
    'vpn.disconnect': () => vpn.stop(),
    'vpn.commands': (input) => vpnCommands(input),
    'vpn.repos': async () => {
      const { owner, api: cnb } = await accountContext()
      const rows = await loadAllRepositories({ maxPages: 100 }, cnb)
      return { owner, rows: rows.map(({ slug, defaultBranch, environments }) => ({ slug, defaultBranch, environments })) }
    },
    'vpn.inspect': async (input) => {
      const { branch, info, source } = await vpnTarget(input)
      // Surface unsupported layouts before asking the user to confirm a commit.
      const { repairLine } = planRepoVpn(source, !info.enabled)
      return { branch, ...info, repairLine, createFile: source === null }
    },
    'vpn.apply': (input) => {
      const job = startJob('vpn')
      vpnApply(input).then(result => finishJob(job, result), err => failJob(job, err))
      return { job }
    },
    status: () => status(),
    'login.begin': async (input) => {
      const view = await beginLogin({ addOnly: input?.addOnly === true })
      const qr = qrSvgPath(view.ticketUrl, { scale: 6, margin: 4 })
      return { ...view, qr }
    },
    'login.poll': () => pollLogin(),
    'login.cancel': async () => {
      attempt = null
      return { state: 'none' }
    },
    'login.logout': () => logout(),
    'login.importToken': (input) => importToken(input),
    // The vault. Listing never returns a secret; switching never asks for a scan.
    'accounts.list': () => listAccounts(),
    'accounts.switch': (input) => switchAccount(input ?? {}),
    'accounts.rename': (input) => renameAccount(input ?? {}),
    'accounts.remove': (input) => removeAccount(input ?? {}),
    /**
     * 一键清掉「同一身份的多余记录」。
     *
     * 多账号用久了必然出现：同一个 CNB username 因为导入过令牌、又扫码过一次、
     * 或令牌被手动改过，会在列表里留下两三条（身份相同、id 不同）。切换时选到
     * 哪条全看运气，所以给一个明确的清理动作：保留当前使用那条与最近使用那条，
     * 其余同身份的删掉。
     */
    'accounts.dedupe': () => dedupeAccounts(),
    'token.doctor': () => diagnoseToken(),
    'token.remint': (input) => remintToken(input ?? {}),
    'login.scopes': async () => {
      const table = await fetchScopeTable({ web: webOrigin })
      return {
        grantable: table.length,
        full: fullScopes(table),
        plugin: pluginScopes(table),
        note: 'CNB 的授权范围必须带 :r/:rw 级别；不带级别的名字会被丢弃，令牌将没有任何权限。',
      }
    },
    /**
     * NPC 相关：搜索可用角色、直接派活（不再绑定 Issue）、查询进度与结果。
     *
     * 触发方式仍然是 CNB 的 `@NPC` 提及，但派活只提交「要求」文本，
     * 不再读取或回写 Issue；进度和结果通过构建状态/阶段日志持久化展示。
     */
    /**
     * NPC 角色清单。
     *
     * 分两种模式：
     *   · 不传 key  → 返回**内置的热门清单**（40 个，按 built/pr 排序）
     *   · 传了 key  → 走 `/search/npc` 实时搜（模糊匹配，最多 20 条）
     *
     * 为什么要内置：那个接口空 key 直接 400，没有「列出全部」的能力。
     * 用户第一次打开面板时应该就能看到一串能用的 NPC，而不是面对一个
     * 要求输入关键词的搜索框 —— 他连有哪些角色都不知道，怎么搜。
     */
    'npc.search': async (input) => {
      const key = asString(input?.key)
      if (key === undefined || key.trim() === '') {
        /**
         * 不给关键词时：**先拉官方周榜**（实时），失败才退回内置快照。
         *
         * `/ranks/npc/weekly` 返回 73 个 NPC 的当前热度，天然按 built 排好；
         * 内置清单只是它某一天的副本。既然能拿到实时的，就不该用快照糊弄。
         *
         * 但周榜只有「仓库级」条目、且没有角色细分与速度/倍率 —— 那部分
         * 仍需内置的 roleStats 补（接口层拿不到，见 hot-npcs.js 的说明）。
         */
        let live = null
        try {
          live = await client().npcRanks({ period: asString(input?.period) ?? 'weekly' })
        } catch {
          live = null
        }
        if (live !== null && live.rows.length > 0) {
          /**
           * 榜单条目的形状（实测）：
           *
           *   WorkBuddyCode          path: ""                  npc_name: "WorkBuddyCode"
           *   deepseek-v4.1-flash    path: "npc/WorkBuddyCode"  npc_name: "deepseek-v4.1-flash"
           *
           * 也就是说：**仓库级**条目的 path 为空、名字就是仓库名；
           * **角色级**条目的 path 指向所属仓库、名字是角色。同一个仓库会
           * 占用多行（每个角色一行），直接照搬会让列表里出现 12 个 CodeBuddy。
           *
           * 所以按 path 归并：path 非空 → 角色，收进对应仓库的 roles；
           * path 为空 → 仓库本身，作为一行。
           */
          const byRepo = new Map()
          for (const row of live.rows) {
            const path = String(row.path ?? '').trim()
            const name = String(row.npc_name ?? '').trim()
            if (name === '') continue
            if (path === '') {
              /* 仓库级条目。 */
              if (!byRepo.has(name)) {
                byRepo.set(name, {
                  slug: name,
                  name,
                  slogan: String(row.npc_slogan ?? ''),
                  built: Number(row.built_total ?? 0),
                  prs: Number(row.merged_pull_total ?? 0),
                  created: Number(row.created_pull_total ?? 0),
                  delta: Number(row.rank_delta ?? 0),
                  isNew: row.is_new_on_rank === true,
                  roles: [],
                })
              }
            } else {
              /* 角色级条目：并入所属仓库。 */
              if (!byRepo.has(path)) {
                byRepo.set(path, {
                  slug: path, name: path, slogan: '',
                  built: 0, prs: 0, created: 0, delta: 0, isNew: false, roles: [],
                })
              }
              const repo = byRepo.get(path)
              if (!repo.roles.includes(name)) repo.roles.push(name)
              /**
               * 角色的热度单独累加到仓库行上会让数字虚高（仓库行本来就有
               * 自己的汇总值），所以这里只在仓库行还没被榜单给出时才累加。
               */
              if (repo.built === 0) repo.built += Number(row.built_total ?? 0)
            }
          }
          /**
           * 用内置清单补角色与指标 —— 榜单不给这些，但用户选角色时需要。
           * 内置里有而榜单没列的仓库也补进来（榜单只有 73 条，不全）。
           */
          for (const entry of HOT_NPCS) {
            const existing = byRepo.get(entry.slug)
            if (existing === undefined) {
              // 主条目用 slug 建行；别名条目（如 npc/CodeBuddy）作为别名挂在主条目上，
              // 不再单独多出一行同名 NPC。
              byRepo.set(entry.slug, { ...entry, name: entry.slug })
              continue
            }
            /**
             * **合并**两侧的角色，不是「榜单空时才用内置」。
             *
             * 榜单是实时的，但它只统计「近期有人跑过」的角色 —— WorkBuddyCode
             * 有 12 个模型，榜上只出现 8 个。只填 8 个会让用户以为
             * 另外 4 个不存在。内置清单来自 NPC 页面的完整角色表，
             * 所以以它为准补齐，榜上多出来的也保留（那是新增角色）。
             *
             * 顺序：榜单角色在前（有真实热度），内置的追加在后。
             */
            /**
             * 角色以内置（NPC 页面）为准并保持页面顺序；榜单多出来的角色
             * 追加在后面（那是新角色），但历史遗留角色（retiredRoles，比如
             * 已从页面移除的 hy4-flash）不再放进下拉 —— 榜单统计里还会出现它们。
             */
            const retired = new Set(entry.retiredRoles ?? [])
            const merged = []
            for (const role of entry.roles ?? []) {
              if (!retired.has(role) && !merged.includes(role)) merged.push(role)
            }
            for (const role of existing.roles) {
              if (!retired.has(role) && !merged.includes(role)) merged.push(role)
            }
            existing.roles = merged
            existing.roleStats = entry.roleStats ?? existing.roleStats ?? null
            // 榜单只给角色热度、不给仓库文案；内置快照里的 slogan/prs 补上，
            // 免得合并后的行在面板里没有简介（原先靠「整行来自内置」才带得上）。
            if (!existing.slogan && entry.slogan) existing.slogan = entry.slogan
            if (!existing.prs && entry.prs) existing.prs = entry.prs
            if (!existing.name || existing.name === existing.slug) existing.name = entry.name ?? existing.name
          }
          /**
           * 榜单里还有一类「孤儿汇总行」：path 为空的 `WorkBuddyCode` / `CodeBuddy`，
           * 它是整个 NPC 渠道的总计（如 CodeBuddy 798k），而 `npc/WorkBuddyCode`
           * 是它某个渠道的分项。两者都留着会出现两行同名的 CodeBuddy，
           * 用户不知道该选哪个。
           *
           * 处理：孤儿行**没有角色**、且能找到同名（或别名）的 `npc/` 前缀行时，
           * 把它的热度并入后者（那是真正可触发的入口），孤儿行丢弃。
           */
          for (const entry of [...byRepo.values()]) {
            if (entry.roles.length > 0 || entry.built === 0) continue
            const target = byRepo.get(`npc/${entry.slug}`)
              ?? [...byRepo.values()].find((row) => (findHotNpc(row.slug)?.aliases ?? []).includes(`npc/${entry.slug}`))
            if (target === undefined) continue
            target.built = Math.max(target.built, entry.built)
            target.totalBuilt = entry.built
            byRepo.delete(entry.slug)
          }

          const items = [...byRepo.values()]
            .filter((entry) => entry.roles.length > 0 || entry.built > 0)
            .sort((a, b) => (b.totalBuilt ?? b.built) - (a.totalBuilt ?? a.built))
          return {
            total: items.length,
            items,
            roleStats: findHotNpc(NPC_PRIMARY_SLUG)?.roleStats ?? {},
            updatedAt: live.updatedAt,
            period: live.period,
            source: 'rank',
          }
        }
        return {
          total: HOT_NPCS.length,
          items: HOT_NPCS,
          roleStats: findHotNpc(NPC_PRIMARY_SLUG)?.roleStats ?? {},
          source: 'builtin',
        }
      }
      const rows = await client().searchNpcs({ key: key.trim(), topN: asNumber(input?.topN, 20) })
      /**
       * 实时结果的字段名不稳定，统一成面板认识的结构：
       *   mention 是最终传给 `npc/start` 的文本
       */
      const items = rows.map((entry) => {
        const name = String(entry.name ?? entry.title ?? '')
        const slug = String(entry.slug ?? entry.repo ?? '')
        return {
          name,
          slug,
          slogan: String(entry.slogan ?? entry.description ?? ''),
          built: Number(entry.built_count ?? 0),
          prs: Number(entry.pull_request_merged_count ?? 0),
          mention: slug === '' ? `@${name}` : `@${slug}(${name})`,
        }
      })
      return { total: items.length, items, source: 'search' }
    },
    'npc.dispatch': (input) => npcDispatchOp(input ?? {}),
    'npc.tasks': (input) => npcTasksOp(input ?? {}),
    'npc.progress': (input) => npcProgressOp(input ?? {}),
    'npc.cancel': (input) => npcCancelOp(input ?? {}),
    'npc.remove': (input) => npcRemoveOp(input ?? {}),
    // 面板 UI 状态持久化（当前页签/筛选/表单/选中项）
    'ui.state.get': () => uiStateGetOp(),
    'ui.state.set': (input) => uiStateSetOp(input ?? {}),
    'repos.list': (input) => listRepositories(input ?? {}),
    'repos.status': (input) => repositoryStatus(input ?? {}),
    'repos.create': (input) => createRepository(input ?? {}),
    /**
     * 制品仓库（maven / npm / docker …）列表。
     *
     * 只读 —— CNB 的 OpenAPI 没有创建制品库的接口（`GET /{slug}/-/registries`
     * 与 `DELETE /{registry}` 之外什么都没有）。所以面板把已建的列出来，
     * 新建按钮直接指到网页上那个表单，而不是假装能代劳。
     */
    /**
     * 创建制品仓库。
     *
     * 走 Web 会话（Cookie），因为 OpenAPI 没有这个端点 —— 详见
     * `cnb-client.js` 里 `createRegistry` 的注释。用 token 打同一个路径只会 404。
     */
    'registries.create': async (input) => {
      const slug = asString(input?.slug)
      const name = asString(input?.name)
      if (slug === undefined || name === undefined) throw new CnbError('需要组织路径与制品库名')
      /**
       * 类型白名单 —— CNB 的 ArtifactoryType 一共 9 种。
       *
       * 不传则默认 maven；传了不认识的值直接拒，而不是原样转发 ——
       * 服务端对未知 kind 的反应是 400 Bad Request，没有说明，
       * 用户只会看到「创建失败」而不知道为什么。
       */
      const KINDS = ['maven', 'npm', 'pypi', 'nuget', 'ohpm', 'composer', 'cargo', 'conan', 'generic']
      const kind = asString(input?.kind) ?? 'maven'
      if (!KINDS.includes(kind)) throw new CnbError(`不支持的制品库类型 ${kind}；可用：${KINDS.join(' / ')}`)
      const created = await client().createRegistry(slug, {
        name,
        kind,
        visibility: asString(input?.visibility) ?? 'private',
        description: asString(input?.description) ?? '',
      })
      return created
    },
    'registries.list': async (input) => {
      const slug = asString(input?.slug)
      if (slug === undefined) throw new CnbError('需要组织路径')
      const rows = await client().registries(slug)
      return { slug, total: Array.isArray(rows) ? rows.length : 0, items: rows }
    },
    'repos.delete': (input) => deleteRepository(input ?? {}),
    // 批量 / 自动清理 —— 两个操作分开：一个是人当场点的，一个是设置驱动的。
    'cleanup.preview': async (input) => {
      const options = input ?? {}
      // 预演永远走批量删除的 dryRun 分支，所以「预览」与「真删」用的是同一段选仓库逻辑。
      return deleteRepositories({ ...options, confirm: false, dryRun: true })
    },
    'cleanup.delete': (input) => deleteRepositories(input ?? {}),
    'cleanup.status': async () => cleanupStatus(),
    'cleanup.cycle': (input) => cleanupCycle(input ?? {}),
    // 环境记录单独一条：它默认开着、判据也不同（运行中的永不动），不该只藏在 cycle 里。
    'cleanup.environments': (input) => environmentCleanup(input ?? {}),
    'cleanup.setup': (input) => cleanupSetup(input ?? {}),
    'cleanup.settings': (input) => writeCleanupSettings(input ?? {}).then(async (result) => {
      startCleanupTimer(result.settings)
      /**
       * 打开自动清理时**立刻跑一轮**。
       *
       * `setInterval` 的第一跳在一个完整间隔之后（默认 30 分钟）。用户勾上开关、
       * 看到「已开启」，然后什么都不发生 —— 而那一轮本来该当场跑。这里补上，
       * 代价只是一次读列表，但它兑现了「已开启」这句话。
       *
       * 只在从关到开的那一刻补跑：每次改窗口长度都全量扫一遍没有意义。
       */
      const justEnabled = result.previous?.enabled !== true && result.settings.enabled === true
      let immediate = null
      if (justEnabled) {
        immediate = await cleanupCycle({ force: true }).catch((error) => ({ error: message(error) }))
      }
      return {
        ...result,
        timer: cleanupState.timer === null ? null : { intervalMinutes: cleanupState.timer.intervalMinutes, nextAt: cleanupState.timer.nextAt },
        ...(immediate === null ? {} : { immediate }),
      }
    }),
    'workspaces.list': (input) => listWorkspaces(input ?? {}),
    'workspaces.open': (input) => openEnvironment(input ?? {}),
    'workspaces.detail': (input) => environmentDetail(input ?? {}),
    'workspaces.stop': (input) => closeEnvironment(input ?? {}),
    'workspaces.delete': (input) => removeEnvironment(input ?? {}),
    'usage.ai': composerCredits,
    'usage.list': (input) => usage(input ?? {}),
    'gateway.probe': (input) => gatewayProbe(input ?? {}),
    'gateway.survey': (input) => gatewaySurvey(input ?? {}),
    'gateway.autopick': (input) => autopickGateway(input ?? {}),
    'gateway.importToken': (input) => importGatewayToken(input ?? {}),
    'gateway.guide': (input) => gatewayTokenGuide(input ?? {}),
    'gateway.adoptAmbient': (input) => adoptAmbientGatewayToken(input ?? {}),
    'gateway.token': async () => {
      const found = await readGatewayToken()
      return found === undefined ? { stored: false } : { stored: true, repo: found.repo, savedAt: found.savedAt }
    },
    'gateway.configure': (input) => configureGateway(input ?? {}),
    // ------------------------------------------------------------ 模板市场

    /**
     * 模板目录：搜索、按标签筛、翻页。
     *
     * 目录随插件发布（抓自 Zeabur 公开 GraphQL 的 1825 条），所以离线也能用；
     * 传 `refresh: true` 时才回源 —— 目录变动不频繁，每次都打网络只会让页签变慢。
     */
    'market.list': async (input = {}) => {
      if (input.refresh === true) {
        const fresh = await refreshMarketCatalog()
        // 刷新后标签统计也变了（新目录 + 合成的 Agent 分类），必须一起返回，
        // 否则面板点完「刷新目录」分类条会变成空数组。
        return { ...searchTemplates(input), refreshed: fresh, tags: templateTags() }
      }
      return { ...searchTemplates(input), tags: templateTags() }
    },
    'market.tags': async () => ({ tags: templateTags() }),
    'market.detail': async (input = {}) => {
      const template = findTemplate(input.code)
      if (template === undefined) throw new CnbError(`模板目录里没有 ${input.code}`)
      if (template?.dshTemplate === true) return dshDetail(template)
      const plan = planDeployment(template, { env: input.env ?? {} })
      const verdict = deploymentVerdict(plan)
      const imageCheck = verdict.blocked ? null : await probeTemplateImages(plan)
      return {
        code: template.c,
        name: template.n,
        tags: template.g ?? [],
        deployments: template.d ?? 0,
        icon: template.ic ?? ``,
        description: template.z || template.e || '',
        variables: plan?.variables ?? template.v ?? [],
        gateway: plan?.gateway ?? null,
        externalService: plan?.externalService ?? null,
        services: plan ? plan.services.map((service) => ({
          name: service.name, image: service.image, ports: service.ports.map(({ port, kind }) => ({ p: port, t: kind })),
          kind: service.kind,
        })) : (template.s ?? []).map((service) => ({
          name: service.n,
          image: service.i,
          ports: service.p ?? [],
          kind: imageKind(service.i)?.leaf ?? null,
        })),
        plan: plan === null ? null : planSummary(plan),
        /**
         * 能不能部署 —— 用 `deploymentVerdict()` 统一判定，不再只看 `plan !== null`。
         *
         * 原来只要生成得出 plan 就显示「可部署」，而审计发现 52 个模板的
         * 应用容器只有源码没有镜像（主服务会落到数据库上）、24 个模板没有任何
         * 端口（预览地址无从产生）。这两种部署出去必然打不开，面板得先说清楚。
         */
        verdict,
        deployable: !verdict.blocked && imageCheck?.ok !== false,
        /**
         * 镜像能不能拉到 —— 在用户点「部署」之前就告诉他。
         *
         * 起因是一个真实故障：`gcli2api` 模板写的是 `ghcr.io/su-kaka/gcli2api`，
         * 而这个 GHCR 包已不再匿名可拉（token 403、上游 GitHub 仓库 404）。
         * 部署流程照常建仓库、起环境，然后 `docker run` 失败 —— 用户看到的是
         * 「环境 running、页面打不开、没有地址」，十几分钟才可能猜到是镜像没了。
         */
        imageCheck,
        /**
         * CNB 源码仓库条目：把它和镜像模板区分开，面板据此换按钮组。
         */
        kind: template.kind === 'cnb-repo' ? 'cnb-repo' : 'template',
        repo: template.repo ?? null,
        category: template.cnbCat ?? null,
        language: template.languages ?? null,
        forks: typeof template.forks === 'number' ? template.forks : null,
        site: template.site ?? null,
        /** 启动类型：gpu 表示需要 GPU 节点（无额度时启动会失败）。 */
        runMode: template.runMode ?? null,
        /**
         * 上游配置不完整的标记：模板声明了应用，但镜像栏填的是数据库/基础运行时。
         * 面板据此在详情里给出明确提示，避免用户部署完看到 5432 端口才发现不对。
         */
        suspect: template.serviceSuspect === true,
        cpus: { min: MARKET_CPUS_MIN, max: MARKET_CPUS_MAX, default: MARKET_CPUS_DEFAULT, choices: marketCpusChoices() },
        /**
         * 「这个模板会补哪些管理员配置」的摘要。
         *
         * 面板用它把话说明白：哪些变量会自动生成、哪些要等环境起来才有域名。
         * 不告诉用户的话，他只会看到一个空输入框，以为「留空＝不安全」，
         * 或者反过来以为「留空＝用默认口令」——两种猜法都会出错。
         */
        admin: plan === null
          ? adminProfileSummary(template, (template.s ?? [])[0]?.i ?? '')
          : {
              ...adminProfileSummary({ ...template, v: plan.variables }, plan.primary.image),
              domainKeys: plan.admin.injected.filter((key) => !key.startsWith('recipe:')),
            },
      }
    },
    /**
     * 模板市场可选的 CPU 档位。
     *
     * 与 `market.detail` 一起下发给面板：核数的合法范围是平台的硬约束
     * （amd64 1~64，arm64 1~16，GPU 固定 16），不该让用户在一个自由文本框里
     * 猜 —— 猜大了平台报 "No runner for ... cpus: 65"，猜 0 则被平台悄悄按
     * 8 核计费。所以范围由 Host 端持有，面板只负责渲染下拉框。
     */
    'market.cpus': async () => ({
      min: MARKET_CPUS_MIN,
      max: MARKET_CPUS_MAX,
      default: MARKET_CPUS_DEFAULT,
      presets: MARKET_CPUS_PRESETS,
      choices: marketCpusChoices(),
      memoryPerCpuGb: 2,
      note: '0.5 核需要节点支持，CNB amd64 节点支持 1~64 核（任意整数），内存 = 核数 × 2GB；未填或非法值回落到 ' + MARKET_CPUS_DEFAULT + ' 核。',
    }),
    'market.repair': (input) => startMarketRepair(input ?? {}),
    'market.repair.status': (input) => marketRepairStatus(input ?? {}),
    'market.repair.resume': (input) => resumeMarketRepair(input ?? {}),
    'market.plan': (input) => previewDeployment(input ?? {}),
    'market.deploy': (input) => deployTemplate(input ?? {}),
    /**
     * 查询后台任务（部署 / 刷新地址）。
     *
     * 面板拿到 `market.deploy` 返回的 job 号后，用它来取真实结果。
     * `state` 为 running / done / failed；done 时 `result` 就是原来同步返回的那份数据。
     */
    'market.job': async (input) => {
      const id = asString(input?.id)
      if (id === undefined) throw new CnbError('需要 job id')
      const view = jobView(id)
      if (view === null) throw new CnbError(`没有这个任务：${id}（超过 15 分钟的任务会被清理）`)
      return view
    },
    'market.deployments': async () => listDeployments(),
    'market.refresh': (input) => refreshDeployment(input ?? {}),
    'cloud.state': async () => cloudGatewayState(),
    /**
     * 可选组织清单，给面板的「组织」下拉用。
     *
     * ## 为什么要有这个操作
     *
     * 原来面板上「组织」是个自由输入框，要用户手打 `your-org`。这有两个问题：
     *   · 名字打错时后台报 `10009 path conflicts` 或 404，看起来像平台故障；
     *   · 用户多半不知道自己属于哪些组织，得先去 CNB 网站查一遍再回来填。
     *
     * 这里直接把 `/user/groups` 的结果按面板需要的形状返回：`slug` 用于提交，
     * `name`/`role` 用于展示。网络或权限失败时返回空清单 + `reason`，让面板
     * 降级成「手填」而不是整块报错 —— 选组织只是便利，不该挡住接入。
     */
    'cloud.orgs': async () => {
      try {
        const groups = await client().myGroups()
        const items = groups
          .map((group) => {
            const slug = asString(group?.path) ?? asString(group?.name)
            if (slug === undefined) return null
            return {
              slug,
              name: asString(group?.name) ?? slug,
              role: asString(group?.access_role) ?? null,
              avatar: asString(group?.avatar) ?? null,
            }
          })
          .filter((item) => item !== null)
        return { ok: true, items, count: items.length, reason: null }
      } catch (error) {
        return { ok: false, items: [], count: 0, reason: message(error) }
      }
    },
    'keepalive.status': (input) => keepaliveStatus(input ?? {}),
    'keepalive.setup': (input) => keepaliveSetup(input ?? {}),
    'keepalive.automate': (input) => keepaliveAutomate(input ?? {}),
    'keepalive.immortal': (input) => immortalCycle(input ?? {}),
    /**
     * 云网关地址同步状态 —— 面板上显示「上次检查何时、有没有改过」。
     *
     * 单独一个只读接口：巡检是后台行为，用户在面板上看不到就会怀疑它没在跑。
     */
    /**
     * 「项目地址守护」的仓库勾选清单。
     *
     * 读：返回已勾选的仓库 + 当前所有有环境的仓库（面板据此渲染可选项）。
     * 写：整体覆盖（勾选/取消都走同一条，避免「加」和「删」两套语义）。
     */
    'cloud.watchList': async () => {
      const selected = await readWatchList()
      const gatewayRepo = guardedGateway()
      let candidates = []
      try {
        const list = await client().workspaces({ page: 1, pageSize: 100 })
        const seen = new Set()
        for (const item of list.items ?? []) {
          const slug = asString(item.slug)
          if (slug === undefined || seen.has(slug)) continue
          seen.add(slug)
          candidates.push({
            repo: slug,
            sn: item.sn ?? null,
            status: item.status ?? null,
            /** 网关仓库不可取消：它是这个插件自己的，地址必须跟上。 */
            locked: slug === gatewayRepo,
          })
        }
      } catch {
        candidates = []
      }
      for (const repo of selected ?? []) {
        if (!candidates.some((entry) => entry.repo === repo)) candidates.push({ repo, status: 'missing', locked: repo === gatewayRepo })
      }
      return { selected, candidates, gatewayRepo, fallback: selected === null }
    },
    /** 覆盖写入勾选清单。`list` 传 [] 表示一个都不守（网关仍然强制守）。 */
    'cloud.watchSet': async (input) => {
      if (!Array.isArray(input?.list)) throw new CnbError('缺少守护清单')
      const gateway = guardedGateway()
      const written = await writeWatchList(input.list.map(requireRepo).filter((repo) => repo !== gateway))
      if (written.ok !== true) throw new CnbError(`保存失败：${written.reason ?? '未知原因'}`)
      syncState.watched = syncState.watched.filter((item) => written.list.includes(item.repo))
      runPatrol()
      return { ok: true, list: written.list, watched: syncState.watched }
    },
    'cloud.syncStatus': async (input) => ({ ...syncState, intervalMs: SYNC_INTERVAL_MS }),
    'cloud.syncNow': async (input) => {
      const repo = asString(input?.repo)
      if (!repo || repo === guardedGateway()) return syncGatewayAddress({ force: true })
      return checkAddress(repo, false, true)
    },
    'cloud.patrol': async () => {
      runPatrol()
      return { accepted: true }
    },
    '__debugWrite': async (input) => writeFilesThroughBuild({ repo: requireRepo(input.repo), files: [{ path: input.path, content: input.content }], message: input.message ?? 'chore: restore' }),
    '__debugRead': async (input) => ({ text: await readRepoText(input ?? {}) }),
    'keepalive.autopilot': (input) => autopilot(input ?? {}),
    /**
     * 本地直连：用本进程的流水线令牌直接打上游，不起容器、不占环境。
     *
     * 这是三条路里最快的一条（实测 1–1.8 秒），前提是 dsh 自己就跑在云环境里
     * —— 那种情况下 `CNB_TOKEN` 本来就在进程环境里，没必要为它另起环境。
     */
    'local.state': async () => {
      const availability = localGatewayAvailability()
      return {
        ...availability,
        upstream: availability.repo === null ? null : localUpstreamUrl(availability.repo),
        models: MODEL_CHOICES.map((entry) => ({ id: entry.id, label: entry.label ?? entry.id })),
        note: availability.available
          ? '这条路径零调度：直接打上游，延迟等于模型思考时间。'
          : `${availability.reason} 可以在云原生环境里启动 dsh 来启用这条路径。`,
      }
    },

    /**
     * 把本地直连写成 provider。
     *
     * key 用占位值：上游认的是流水线令牌（在进程环境里，由 provider 的
     * apiKeyEnv 指过去），不需要用户手填任何东西。
     */
    'local.wireProvider': async (input = {}) => {
      const availability = localGatewayAvailability()
      if (!availability.available) throw new CnbError(availability.reason)
      const route = normalizeProviderRoute(input.route ?? 'cnb-local').route
      const stored = await readModelImportSettingsSafe()
      const requested = Array.isArray(input.models) && input.models.length > 0
        ? input.models.map((entry) => String(entry)).filter((id) => isImportableModel(id))
        : stored.settings.selected
      const models = requested.length > 0
        ? buildImportedModelProfiles(requested, stored.settings)
        : buildImportedModels(stored.settings)
      /**
       * 这一条**生成一个本机反代**而不是让 pi-ai 直连上游：
       * 上游路径是 `/-/ai-ide/v2/...`，不是 OpenAI 的 `/v1/chat/completions`，
       * pi-ai 打不通。而本机已经有 `GatewayProxy` 负责做这个协议转换
       * （它同时处理流式聚合和上游错误归类）。
       *
       * 所以 provider 指向本机的 8793，令牌由那个代理自己从环境里取。
       */
      const result = await wireCloudProvider({
        repo: `local/${availability.repo}`,
        displayName: '本地直连（零调度）',
        // 8791 是部署里已经在跑的直连代理（本机 → 上游，实测 1.7s）。
        // 8793 是插件自己会拉起的那条；优先用活着的那个。
        baseURL: asString(input.baseURL) ?? 'http://127.0.0.1:8791/v1',
        apiKeyEnv: 'CNB_PROXY_KEY',
        key: asString(input.key) ?? 'local-direct',
        models,
        route,
        makeDefault: input.makeDefault === true,
      })
      return {
        ...result,
        route,
        repo: availability.repo,
        upstream: localUpstreamUrl(availability.repo),
        models: models.map((model) => model.id),
        note: '需要本机 8793 代理在跑（插件会在云环境里自动拉起它）。',
      }
    },

    'keepalive.selfHeal': (input) => selfHealGateway(input ?? {}),
    'keepalive.ping': (input) => keepalivePing(input ?? {}),
    'cloud.provision': async (input) => {
      const result = await provisionGateway(input ?? {})
      cloudState = {
        at: new Date().toISOString(),
        ready: result.ready,
        route: result.provider?.route,
        repo: result.repo,
        baseURL: result.harvest.url ?? null,
        apiKeyEnv: CLOUD_KEY_REF,
        models: result.harvest.models ?? [],
        port: result.port,
        steps: result.steps,
      }
      return result
    },
    'cloud.harvest': async (input) => {
      const harvest = await harvestGatewayFromLogs(input ?? {})
      if (harvest.ok) {
        cloudState = {
          ...cloudState,
          at: new Date().toISOString(),
          ready: cloudState.ready === true && cloudState.repo === harvest.repo,
          repo: harvest.repo,
          baseURL: harvest.url,
          apiKeyEnv: CLOUD_KEY_REF,
          models: harvest.models,
          port: harvest.port ?? DEFAULT_CLOUD_PORT,
        }
        void rememberCloudStateSnapshot()
      }
      return harvest
    },
    'cloud.verify': (input) => probeCloudGateway(input ?? {}),
    /**
     * 把某一条已接入的网关切成「当前」——即让它成为默认模型的 provider。
     *
     * 多组织下这是最常用的动作：模型选择器里虽然有 `cnb-yvkongzhuimeng` 和
     * `cnb-catboy98` 两个 provider，但「默认用哪个」只能有一个。这里有两点
     * 值得写清楚：
     *
     *   · 只改 `agent-default-model`，**不动**任何 provider 的定义 —— 切回来
     *     随时可以，不会丢配置；
     *   · 只允许切到本插件自己写的路由（`apiKeyEnv` 以 `DSH_CLOUD_GW_KEY` 开头），
     *     避免误改用户手写的其它 provider。
     */
    'cloud.use': async (input = {}) => {
      const route = asString(input.route)
      if (route === undefined) throw new CnbError('需要一个 route（用 cloud.state 的 gateways[].route）')
      const all = gatewaysFromConfig()
      const target = all.find((entry) => entry.route === route)
      if (target === undefined) {
        throw new CnbError(`没有名为 ${route} 的云网关。已接入：${all.map((entry) => entry.route).join(', ') || '（无）'}`)
      }
      const editor = ctx.get('configEditor')
      if (!editor) throw new CnbError('当前 profile 没有 configEditor，无法切换默认 provider')
      const entries = editor.entries()
      const piEntry = entries.find((entry) => entry.options?.id === 'llm-pi-ai')
        ?? entries.find((entry) => entry.options?.name === '@deepseek-ai/dsh-llm-pi-ai')
      const defaultEntry = entries.find((entry) => entry.options?.id === 'agent-default-model')
      if (piEntry === undefined || defaultEntry === undefined) throw new CnbError('profile 未挂载 llm-pi-ai 或 agent-default-model')
      /**
       * 选哪个模型。
       *
       * 优先级：**当前默认模型如果也在目标网关里，就保留它** → 否则用目标清单
       * 第一个。早先直接取 `models[0]`，于是「切回旧网关」会把你原本用的
       * `deepseek-v4.1-flash` 悄悄换成清单排头的 `hy4-flash` —— 用户只是想换
       * 组织，不该顺带被换了模型。
       */
      const currentModel = asString(defaultEntry.options?.config?.model)
      const keepCurrent = currentModel !== undefined && target.models.includes(currentModel)
      const model = keepCurrent ? currentModel : target.models[0]
      if (model === undefined) throw new CnbError(`${route} 没有可用的模型清单，无法切换`)
      let written = false
      try {
        await editor.edit(defaultEntry, (current) => ({ ...current, ...modelSelection(route, model) }))
        written = true
      } catch (error) {
        if (!isOverlayRefusal(error)) throw error
      }
      cloudState = { ...cloudState, route, repo: target.repo, baseURL: target.baseURL, apiKeyEnv: target.apiKeyEnv }
      void rememberCloudStateSnapshot()
      return {
        switched: true,
        route,
        org: target.org,
        model,
        baseURL: target.baseURL,
        /** false 表示被更高优先级的 `--patch` 层挡住，需要改那一层。 */
        written,
        ...(written ? {} : { reason: 'agent-default-model 被更高优先级层接管，需要改 --patch 层才生效' }),
      }
    },
    'cloud.wire': async (input) => {
      const repo = requireRepo(input?.repo)
      const baseURL = asString(input?.baseURL)
      const key = asString(input?.key)
      if (baseURL === undefined) throw new CnbError('需要云网关的 baseURL（形如 https://xxx-8794.cnb.run/v1）')
      if (key === undefined) throw new CnbError('需要云网关的访问 key')
      // 没给模型就沿用上一次开通/采集的清单，最后才退回候选表。
      //
      // 退回候选表是**最后**手段：它可能包含这个组织没开通的模型，写进 provider
      // 就是一个点了必然失败的选项。所以已采集到的清单优先 —— 那是云端实测过的。
      const fromInput = Array.isArray(input?.models) && input.models.length > 0
        ? input.models.map((entry) => asString(entry)).filter(Boolean)
        : null
      // 没给清单时的优先级：已采集的 → 当面问网关 → 候选表。
      //
      // 「当面问」这一步是关键：`/v1/models` 由云网关自己回答，那是**实测过**的
      // 清单（探测阶段已经把没额度的剔掉了）。退回候选表是最后手段 —— 它可能
      // 包含这个组织没开通的模型，写进 provider 就是一个点了必然失败的选项。
      let models = fromInput
      if (models === null && Array.isArray(cloudState.models) && cloudState.models.length > 0) {
        models = cloudState.models
      }
      if (models === null) {
        const listed = await fetchModelsFromGateway({ baseURL, key }).catch(() => null)
        models = listed !== null && listed.length > 0 ? listed : null
      }
      const catalogSource = models === null ? 'candidates' : (fromInput !== null ? 'input' : 'gateway')
      const provider = await wireCloudProvider({
        repo,
        baseURL,
        key,
        models: models ?? DEFAULT_CANDIDATES,
        route: normalizeProviderRoute(input?.route).route,
        makeDefault: input?.makeDefault !== false,
      })
      // 「配好了」和「对话真的在用」是两件事：DSH 的模型选择是**按会话**记住的，
      // 老会话里存的还是上一个 provider（本部署是 `cnb` 那条本地代理），配置写进去
      // 也不会改变它。所以要显式把会话选择也切过来，否则用户看到的就是「配好了但
      // 对话还是老模型」。
      // 只调查、不偷改：会话选择只有 DSH 的 session 服务能写，插件改文件会被
      // 运行中的进程覆盖回去（实测 10 秒内被写回）。所以这里给出的是结论 + 指引。
      const route = normalizeProviderRoute(input?.route).route
      if (!provider.models) return { ...provider, catalogSource }
      models = provider.models
      const model = models[0]
      const survey = surveySessionSelections({ home: harnessHome(), route, availableModels: models })
      const adopted = describeSessionAdoption({ route, model, survey })
      cloudState = {
        ...cloudState,
        at: new Date().toISOString(),
        ready: provider.written === true,
        route,
        repo,
        baseURL,
        apiKeyEnv: CLOUD_KEY_REF,
        models,
        port: cloudState.port ?? DEFAULT_CLOUD_PORT,
      }
      return { ...provider, catalogSource, sessionAdoption: adopted }
    },
    'cloud.scaffold': async (input) => {
      // 只生成不写盘：面板用它做「先看我要放进仓库的是什么」。
      const port = asNumber(input?.port, DEFAULT_CLOUD_PORT)
      const models = gatewayCandidates(input?.models)
      const key = asString(input?.key) ?? mintGatewayKey()
      const cpus = runnerCpus(input?.cpus, DEFAULT_GATEWAY_CPUS)
      const files = buildScaffold({ key, port, models, repo: asString(input?.repo) ?? '', cpus })
      return {
        key,
        port,
        cpus,
        memoryGb: cpus * 2,
        files: files.map((file) => ({ path: file.path, bytes: Buffer.byteLength(file.content), preview: file.content.slice(0, 400) })),
        cnf: files.find((file) => file.path === '.cnb.yml')?.content ?? '',
      }
    },
  }

  /**
   * Run one operation, normalizing every failure into a result the panel and the
   * tools both understand.
   * @param {string} op @param {unknown} input
   */
  async function runOperation(op, input) {
    const handler = operations[op]
    if (handler === undefined) throw new CnbError(`未知操作：${op}`)
    try {
      return await handler(input)
    } catch (error) {
      // A rejected token is recoverable without the user: the stored web session
      // can mint a fresh one. Do that once, then retry the call that failed, so a
      // token expiry never surfaces as "you need to scan again".
      if (!isRecoverableTokenFailure(error)) throw error
      const healed = await remintToken({ reason: message(error) }).catch(() => ({ ok: false }))
      if (!healed.ok) throw error
      return handler(input)
    }
  }

  /**
   * How long the stored browser session lasts, and when it lapses.
   *
   * CNB's session cookie is opaque, so the lifetime is the one chosen at sign-in
   * (default 7 days, `WECHAT_DEFAULT_LOGIN_DAYS`) and the expiry is derived from
   * when the session was captured. Reporting `unknown` beats inventing a date.
   * @param {{ session?: string, sessionSavedAt?: string, sessionExpiresAt?: string, cookieName?: string, sessionMaxAgeSeconds?: number } | undefined} record
   */
  function sessionLifetime(record) {
    if (record === undefined || typeof record.session !== 'string' || record.session === '') {
      return { stored: false, savedAt: null, expiresAt: null, remainingMs: null, source: null, cookieName: null }
    }
    const savedAt = record.sessionSavedAt ?? null
    // The server's own Max-Age/Expires is authoritative; only when it sent none does
    // the documented default stand in, and the answer then says it is an estimate.
    const fromServer = typeof record.sessionExpiresAt === 'string' ? record.sessionExpiresAt : null
    const expiresAt = fromServer
      ?? (savedAt === null ? null : new Date(new Date(savedAt).getTime() + DEFAULT_LOGIN_DAYS * 86_400_000).toISOString())
    const remainingMs = expiresAt === null ? null : new Date(expiresAt).getTime() - Date.now()
    return {
      stored: true,
      savedAt,
      expiresAt,
      remainingMs,
      source: fromServer === null ? 'estimated' : 'server',
      cookieName: record.cookieName ?? null,
      maxAgeSeconds: record.sessionMaxAgeSeconds ?? null,
    }
  }

  /**
   * Whether a failure is a token problem the stored session can repair.
   *
   * 401 means the token is not accepted; 10023 means it is accepted but lacks a
   * scope. Both are fixed by minting again with a different grant, and neither is
   * fixed by retrying the same token.
   * @param {unknown} error
   */
  function isRecoverableTokenFailure(error) {
    if (!(error instanceof CnbError)) return false
    if (error.status === 401 || error.errcode === 16) return true
    return error.errcode === 10023
  }

  ctx.effect(() => () => {
    attempt = null
    identity = null
    api = null
  }, 'dsh-cnb: reset session state')

  // 只在 DSH 宿主运行期间巡检。运行中的环境即使快到期也不主动停止。
  const SYNC_INTERVAL_MS = 5 * 60_000
  const syncState = {
    enabled: true, lastRun: null, lastChange: null, lastError: null,
    checks: 0, changes: 0, skipped: 0, lastSn: null,
    repo: null, current: null, watched: [],
  }
  const checkWorkspace = createWorkspaceGuard({
    list: (repo, page, pageSize) => client().workspaces({ page, pageSize, slug: requireRepo(repo), strict: true }),
    open: openEnvironment,
  })

  function guardedGateway() {
    return gatewayFromConfig()?.repo ?? (cloudState.ready ? cloudState.repo : null)
  }

  function projectPreview(repo, businessId) {
    const known = readDeployBook().items.find(item => item.repo === repo)
    const ports = known?.ports?.length ? known.ports : known?.plan?.previewPorts
    const [url = null] = derivePreviewUrls(asString(businessId), ports?.length ? ports : [3080])
    return { url, actual: url, reason: url ? (ports?.length ? '已取得地址' : '预览地址（按 3080 估算）') : '等待端口地址' }
  }

  // CNB 接受启动请求时通常只返回 sn，几秒后才能从列表取得 business_id。
  // 只跟踪本轮新实例。移除守护、切换账号或下一轮巡检替换记录后即停止。
  async function followPreview(row, account) {
    const active = () => syncState.enabled && syncState.watched.includes(row)
    const deadline = Date.now() + 120_000
    while (active() && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 5_000).unref?.())
      if (!active() || await watchRef() !== account) return
      const page = await client().workspaces({ page: 1, pageSize: 100, slug: row.repo, strict: true })
      const live = page.items.find((item) => item.slug === row.repo && item.sn === row.sn)
      if (!live?.business_id || !String(live.status).startsWith('running')) continue
      if (!active() || await watchRef() !== account) return
      Object.assign(row, projectPreview(row.repo, live.business_id), { status: 'running', at: new Date().toISOString() })
      return
    }
  }

  async function checkAddress(repo, gateway, force = false) {
    const at = new Date().toISOString()
    const account = await watchRef()
    const enabled = async () => {
      if (!syncState.enabled || !account || await watchRef() !== account) return false
      return gateway ? guardedGateway() === repo : (await readWatchList())?.includes(repo) === true
    }
    try {
      return await checkWorkspace(repo, enabled, async (space) => {
        const row = { repo, at, sn: space.sn ?? null, status: space.status, restarted: space.restarted === true }
        if (space.note) return { ...row, url: null, reason: space.note, error: space.error ? space.note : undefined }
        if (!gateway) return { ...row, ...projectPreview(repo, space.business_id) }

        const sn = asString(space.sn)
        if (!sn) throw new CnbError('运行中的网关缺少环境编号')
        const current = syncState.current
        if (!force && sn === syncState.lastSn && current) {
          syncState.skipped += 1
          return { ...row, current, actual: current, url: current, changed: false, reason: '地址未变' }
        }
        // 只读新实例的日志，不能用已结束的历史记录兜底。
        const harvest = await harvestGatewayFromLogs({ repo, sn, waitMs: space.restarted ? 120_000 : 20_000 })
        if (!harvest.ok) throw new CnbError(harvest.reason ?? '采集失败')
        if (!await enabled()) throw new CnbError('网关或账号已切换，跳过写入')
        const actual = harvest.url
        const changed = current !== actual
        if (changed) {
          const route = gatewayRoute(repo)
          const provider = await wireCloudProvider({
            repo, baseURL: actual, key: harvest.key, models: harvest.models, route, makeDefault: true,
          })
          if (!provider.written) throw new CnbError(provider.reason ?? provider.hotPath?.reason ?? '网关地址写入失败')
          cloudState = {
            ...cloudState, repo, route, at, ready: true, baseURL: actual, apiKeyEnv: CLOUD_KEY_REF,
            models: harvest.models, port: harvest.port ?? cloudState.port ?? DEFAULT_CLOUD_PORT,
          }
          void rememberCloudStateSnapshot()
          syncState.changes += 1
          syncState.lastChange = { at, from: current, to: actual }
        }
        // 只有成功对齐后才允许下一轮跳过同一个 sn，写入失败必须重试。
        syncState.current = actual
        syncState.lastSn = sn
        return { ...row, current, actual, url: actual, changed, reason: changed ? '地址已更新' : '地址一致' }
      })
    } catch (error) {
      return { repo, at, status: 'error', error: message(error), reason: message(error), changed: false, url: null }
    }
  }

  function gatewayRoute(repo) {
    const configured = gatewayFromConfig()
    return configured?.repo === repo ? configured.route : normalizeProviderRoute(cloudState.route).route
  }

  async function syncGatewayAddress(input = {}) {
    const repo = guardedGateway()
    if (syncState.repo !== repo) {
      syncState.lastSn = null
      syncState.repo = repo
      syncState.current = null
    }
    if (!repo) {
      syncState.gateway = null
      syncState.lastError = null
      return { repo: null, current: null, actual: null, changed: false, reason: '尚未配置云网关' }
    }
    const current = gatewayFromConfig()?.baseURL ?? (cloudState.repo === repo ? cloudState.baseURL : null)
    if (current !== syncState.current) syncState.lastSn = null
    syncState.current = current
    const result = await checkAddress(repo, true, input.force)
    syncState.gateway = result
    syncState.lastError = result.error ?? null
    return result
  }

  async function refreshWatchedAddresses() {
    const account = await watchRef()
    const selected = (await readWatchList()) ?? []
    const gateway = guardedGateway()
    const rows = []
    for (const repo of new Set(selected)) {
      if (repo !== gateway) rows.push(await checkAddress(repo, false))
    }
    const active = rows.length ? (await readWatchList()) ?? [] : []
    if (account !== await watchRef()) return
    syncState.watched = rows.filter((row) => active.includes(row.repo))
    for (const row of syncState.watched) {
      if (!row.restarted || row.url) continue
      void followPreview(row, account).catch((error) => { row.error = message(error) })
    }
    return syncState.watched
  }

  async function patrol() {
    syncState.checks += 1
    syncState.lastRun = { at: new Date().toISOString() }
    await Promise.all([syncGatewayAddress(), refreshWatchedAddresses()])
  }

  function runPatrol() {
    void assistant.patrol().catch(error => { syncState.lastError = message(error) })
    void patrol().catch((error) => { syncState.lastError = message(error) })
  }

  /**
   * 自动清理的进程内定时器。
   *
   * 一个定时器，不是每个设置一个：`cleanup.enable` 每次都先停旧的再起新的，
   * 否则改一次间隔就多一条链，清理会成倍执行。
   *
   * 只在 `settings.enabled === true` 时才真的排期；未开启时定时器不存在，
   * 状态里也如实报 `timer: null`。这是刻意的 —— 一个「看起来在跑其实没跑」
   * 的定时器比没有更糟。
   */
  /**
   * 进程内定时器的句柄，与「可展示的状态」分开存。
   *
   * 这两者**必须分开**：`cleanupState` 会被 `cleanup.status` 原样回给面板，
   * 而 Node 的 `Timeout` 对象带循环引用（`_idlePrev._idleNext` 指回自己）。
   * 一旦句柄混进状态对象，`JSON.stringify` 就抛
   * `Converting circular structure to JSON` —— 路由在写出响应前就断了，
   * 浏览器看到的是「Empty reply from server」，面板上表现为**永远停在
   * 「读取设置…」**，连错误都显示不出来。
   *
   * 实测踩过：只要自动清理开着（句柄非空），整个「仓库」页就停在加载态。
   */
  let cleanupTimerHandle = null

  function stopCleanupTimer() {
    if (cleanupTimerHandle !== null) clearInterval(cleanupTimerHandle)
    cleanupTimerHandle = null
    cleanupState.timer = null
  }

  function startCleanupTimer(settings) {
    stopCleanupTimer()
    if (settings.enabled !== true) return
    const intervalMs = Math.max(5, settings.intervalMinutes) * 60_000
    const handle = setInterval(() => {
      // 定时执行不 throw：一个失败的 tick 不该把进程的定时器打断。
      void cleanupCycle({ force: true }).catch((error) => {
        cleanupState.lastRun = { at: new Date().toISOString(), error: message(error) }
      })
    }, intervalMs)
    // 不要让一个清理定时器把进程钉住：dsh 退出时它必须能退。
    if (typeof handle.unref === 'function') handle.unref()
    cleanupTimerHandle = handle
    // 这里只放**可序列化的描述**：句柄在 `cleanupTimerHandle`，永远不进状态对象。
    cleanupState.timer = {
      startedAt: new Date().toISOString(),
      intervalMinutes: settings.intervalMinutes,
      nextAt: new Date(Date.now() + intervalMs).toISOString(),
      running: true,
    }
  }

  ctx.effect(() => () => stopCleanupTimer(), 'dsh-cnb: stop cleanup timer')

  /**
   * 开机恢复自动清理定时器。
   *
   * 设置是持久化的，定时器是进程级的 —— 不在这里读一次，用户上次开启的自动清理
   * 会在重启后静默失效，而面板上显示 still「已开启」（因为它读的是设置而不是定时器）。
   * 读失败不报错：清理不是插件的主功能，缺一层不该让整个插件起不来。
   */
  /**
   * 开机恢复自动清理定时器，并**立刻补跑一轮**。
   *
   * 只 `startCleanupTimer` 是不够的：`setInterval` 要等一整个间隔（默认 30 分钟）
   * 才第一次触发。用户打开设置、把窗口调成 2 小时、看到「已开启」，然后什么都没有
   * 发生 —— 因为下一跳还在半小时之后，而进程可能在那之前就重启了。
   *
   * 所以这里启动定时器之后立刻跑一轮。它是幂等的（没有候选就什么都不删），
   * 失败也只记在 `lastRun` 里，不会影响插件启动。
   */
  void readCleanupSettings()
    .then(async (stored) => {
      if (stored.settings.enabled !== true) return
      startCleanupTimer(stored.settings)
      // 补跑一轮：让「已开启」当场生效，而不是等下一跳。
      await cleanupCycle({ force: true }).catch((error) => {
        cleanupState.lastRun = { at: new Date().toISOString(), error: message(error) }
      })
    })
    .catch(() => null)

  ctx.effect(() => {
    syncState.enabled = true
    const relay = setInterval(() => {
      void assistant.pollOctop().catch(error => { syncState.lastError = message(error) })
    }, 7000)
    relay.unref?.()
    const timer = setInterval(runPatrol, SYNC_INTERVAL_MS)
    timer.unref?.()
    void credentialsService({ timeoutMs: 15_000 }).then(() => {
      if (syncState.enabled) runPatrol()
    }).catch((error) => { syncState.lastError = message(error) })
    return () => {
      syncState.enabled = false
      clearInterval(relay)
      clearInterval(timer)
    }
  }, 'dsh-cnb: workspace recovery')

  /**
   * Adopt the injected pipeline token once at startup.
   *
   * A CNB workspace injects `CNB_TOKEN` into the container, so this process has it and
   * the gateway accepts it. Adopting it silently means a fresh workspace can use the
   * gateway without anyone copying a value by hand. Nothing is written when the token is
   * absent, when it fails a real gateway call, or when a working credential is already
   * stored — an automatic action must not replace a deliberate one.
   */
  ctx.effect(() => {
    void adoptAmbientGatewayToken()
      .then((result) => {
        adoptOutcome = { at: new Date().toISOString(), ...result }
        if (result.adopted === true) {
          console.info(`[dsh-cnb] adopted the injected CNB_TOKEN for the gateway (${result.repo})`)
        } else {
          console.info(`[dsh-cnb] did not adopt an injected token: ${result.reason}`)
        }
      })
      .catch((error) => {
        // A failure here is not worth interrupting boot for: the panel still offers the
        // manual path, and the reason is visible there.
        adoptOutcome = { at: new Date().toISOString(), adopted: false, reason: message(error) }
        console.warn(`[dsh-cnb] could not adopt the injected CNB_TOKEN: ${message(error)}`)
      })
    return () => {}
  }, 'dsh-cnb: adopt the injected gateway token')

  // ------------------------------------------------------------ 模板市场

  /**
   * 回源刷新目录。
   *
   * 面板要的是「刷新后有多少条」以及「失败时是不是还在用旧目录」—— 静默保留
   * 旧数据会让用户以为刷新成功了。所以成败都带一条 note。
   */
  async function refreshMarketCatalog() {
    const outcome = await writeCatalog()
    return outcome.ok
      ? { ok: true, count: outcome.count, total: outcome.total, note: "目录已更新；新条目立即可查。" }
      : { ok: false, reason: outcome.reason, note: "仍然使用插件自带的目录快照。" }
  }

  /**
   * 从 Zeabur 模板部署一套服务到 CNB 云仓库。
   *
   * 与「模型接入」共用一条链路（建仓库 → 内联构建写文件 → 云原生启动 → 读日志），
   * 但目的地完全不同：那边是让云端跑一个 AI 网关，这边是让云端跑**用户要的
   * 那个应用**。所以 `harvest` 也换了标记协议（`MARKET_*`），不复用网关那套。
   *
   * 为什么必须建仓库：CNB 的云原生开发环境是「一个仓库 + 一个分支」的环境，
   * 没有仓库就没有 `.cnb.yml`，也就没有地方声明 `docker.image`。把模板落到
   * 仓库里，用户之后能在 WebIDE 里改配置、能提交、能重建 —— 这是「部署」而不是
   * 「跑个临时容器」的分界线。
   * @param {{
   *   code: string, org?: string, name?: string, visibility?: string,
   *   cpus?: number, keepalive?: string, env?: Record<string, string>,
   *   waitMs?: number, launch?: boolean,
   * }} input
   */
  /**
   * 把一个 CNB 源码仓库「变成我的」—— 用 Git 镜像复制代替 fork。
   *
   * 为什么不是 fork：CNB 的 OpenAPI 里没有创建 fork 的接口（`/{repo}/-/forks`
   * 只支持 GET，列已有的 fork）。`/-/fork` 在 `cnb.cool` 上是网页路由，对任何
   * 非浏览器请求都回 `400 Invalid argument`，与访问不存在的路径表现一致。
   *
   * 所以用两次 git 操作达到同样效果：
   *
   *   git clone --mirror <源> <dir>
   *   git push --mirror <dir> <目标>
   *
   * `--mirror` 会连同分支、tag、引用一起复制，比浅克隆完整。
   *
   * ## 额度
   *
   * 整段跑在一条 `api_trigger` 构建的 stage 里（几秒到几十秒），**不起 vscode
   * 服务、不建云原生开发环境**。开发核时按环境存活时间计费，这条路只有极短的
   * 构建核时，比开环境的成本低两个数量级。
   *
   * @param {{
   *   template: Record<string, any>,
   *   input: Record<string, any>,
   *   record: (id: string, state: string, detail: unknown) => any,
   *   steps: Array<Record<string, any>>,
   * }} context
   */
  async function cloneCnbRepo(context) {
    const { template, input, record, steps } = context
    const source = requireRepo(template.repo)
    if (source === undefined || source === '') throw new CnbError(`条目 ${template.c} 没有记录源仓库`)

    // 1) 目标组织：没给就用账号第一个
    let org = asString(input.org)
    if (org === undefined) {
      const groups = await client().myGroups()
      const first = groups.map((group) => asString(group.path ?? group.name)).filter(Boolean)[0]
      if (first === undefined) throw new CnbError('这个账号没有任何组织，无法克隆仓库')
      org = first
    }
    record('group', 'ok', org)

    // 2) 目标仓库名：默认沿用源仓库名，冲突就加后缀
    const sourceName = source.slice(source.lastIndexOf('/') + 1)
    const explicitName = asString(input.name)
    let name = explicitName ?? sourceName
    let repo
    const conflicts = []
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        await client().createRepo(org, {
          name,
          visibility: asString(input.visibility) ?? 'private',
          description: `由 dsh-cnb 克隆自 ${source}`,
        })
        repo = `${org}/${name}`
        record('repo', 'ok', repo)
        break
      } catch (error) {
        const conflict = error instanceof CnbError
          && (error.errcode === 10009 || /conflicts with an existing resource/i.test(message(error)))
        if (!conflict) {
          record('repo', 'failed', message(error))
          throw error
        }
        conflicts.push(name)
        if (explicitName !== undefined) {
          throw new CnbError(`${org}/${explicitName} 已经存在（errcode 10009）。换一个仓库名，或留空让它自动加后缀。`)
        }
        name = `${sourceName}-${Math.random().toString(36).slice(2, 6)}`
      }
    }
    if (repo === undefined) throw new CnbError(`连续 ${conflicts.length} 次生成的名字都被占用，请显式指定仓库名`)

    // 3) 用一次内联构建跑 git clone --mirror + push --mirror
    const config = mirrorStageConfig({ source, target: repo, cpus: runnerCpus(input.cpus, undefined) })
    let wrote
    try {
      wrote = await writeFilesThroughBuildRaw({
        repo,
        config,
        message: `chore: clone from ${source}`,
        title: 'dsh-cnb: 克隆 CNB 仓库',
      })
      record('clone', wrote.status === 'success' ? 'ok' : 'failed', { sn: wrote.sn, status: wrote.status })
      if (wrote.status !== 'success') {
        throw new CnbError(`克隆没有成功（${wrote.status}）。查看构建日志：${wrote.buildLogUrl ?? ''}`)
      }
    } catch (error) {
      if (error instanceof CnbError) throw error
      record('clone', 'failed', message(error))
      throw new CnbError(`克隆失败：${message(error)}`)
    }

    /**
     * 克隆完成后**自动启动云环境**（除非输入明确说不要）。
     *
     * 用户要的是「和普通模板一样，部署完就能用」，不是一个只有代码的空仓库。
     * 仓库自带 `.cnb.yml`，启动后平台会按它把服务拉起来。
     *
     * 唯一例外是 GPU 类（`runMode === 'gpu'`）：它们的 `.cnb.yml` 指定了
     * `cnb:arch:amd64:gpu`，没有 GPU 额度时环境起不来，而且 GPU 核时很贵。
     * 这类只克隆、不启动 —— 代码拿到手仍然有价值。
     *
     * 额度说明（用户关心这个）：启动后**会**进入云原生开发计费，按环境存活
     * 时间算，和模板市场里其它模板完全一致。不启动就是零 dev 消耗。
     */
    const shouldLaunch = input.launch !== false && template.runMode !== 'gpu'
    let workspace = null
    if (shouldLaunch) {
      try {
        workspace = await openEnvironment({ repo, branch: 'main' })
        record('launch', 'ok', { sn: workspace.sn, webide: workspace.webide })
      } catch (error) {
        // 启动失败不算克隆失败：代码已经在他仓库里了，可以在网页上手动点。
        record('launch', 'failed', message(error))
      }
    } else {
      record('launch', 'skipped', template.runMode === 'gpu' ? 'requires GPU node' : 'launch: false')
    }

    return {
      repo,
      org,
      name,
      template: template.n,
      code: template.c,
      source,
      steps,
      launched: workspace !== null,
      sn: workspace?.sn ?? null,
      webide: workspace?.webide ?? null,
      jumpUrl: workspace?.jumpUrl ?? null,
      buildLogUrl: workspace?.buildLogUrl ?? wrote.buildLogUrl ?? `${webOrigin}/${repo}/-/build/logs/${wrote.sn}`,
      /** 克隆型条目没有平台托管的预览地址：跑什么由仓库的 .cnb.yml 决定。 */
      urls: [],
      ports: [],
      repoUrl: `${webOrigin}/${repo}`,
      ready: true,
      note: workspace === null
        ? (template.runMode === 'gpu'
            ? '已克隆到你的组织。这个仓库需要 GPU 节点，没有自动启动 —— 有额度时可手动开环境。'
            : '已克隆到你的组织，未启动环境。打开 WebIDE 按仓库说明运行即可。')
        : '已克隆到��的组织并启动环境，打开 WebIDE 即可使用。',
    }
  }

  /**
   * 「镜像一个仓库」的内联 stage 配置。
   *
   * 令牌只从环境变量读（`CNB_TOKEN` 由平台注入流水线），不写进任何文件；
   * push 失败的输出里会把令牌打码，避免它出现在构建日志里。
   */
  function mirrorStageConfig(input) {
    const lines = [
      'cd /workspace',
      'set -u',
      /**
       * 推送凭证不自己拼。
       *
       * 内联构建的 /workspace 就是**目标仓库**的签出，它的 `origin` 已经带好
       * 平台注入的凭证 —— 这也是 scaffoldCommitConfig 一直用 `git push origin`
       * 的原因。之前拼 `https://<token>@cnb.cool/...` 是错的：CNB 的 Git 端点
       * 不认这种 userinfo 形式（日志里 `remote: token:` 是空的），push 于是
       * 拿到 `Repository Not Found`。用既有的 origin 直接绕开认证问题。
       */
      `SRC_URL="https://cnb.cool/${input.source}.git"`,
      /**
       * 先把目标仓库的 origin 取出来，再 cd 走。
       *
       * `/workspace` 是**目标仓库**的签出，它的 origin 已经带平台注入的凭证。
       * 但这个值必须在 `cd "$WORK/repo.git"` **之前**读 —— 一旦进了刚 clone
       * 出来的裸仓库，`git config --get remote.origin.url` 拿到的是源仓库
       * （就是被 fork 的那个），push 过去当然 403。
       * 上一版正是把读取放在了 cd 之后，于是自始至终在往源仓库推。
       */
      'DEST="$(git config --get remote.origin.url 2>/dev/null || true)"',
      'if [ -z "$DEST" ]; then',
      '  echo "MIRROR_ERROR=destination remote is missing"',
      '  exit 1',
      'fi',
      'WORK="/tmp/mirror-$$"',
      'rm -rf "$WORK" && mkdir -p "$WORK"',
      /**
       * 用普通 clone（不是 --mirror）：需要一个**工作区**来改 `.cnb.yml`。
       *
       * 裸仓库没有工作树，要改文件得额外建 worktree；普通 clone 直接就有，
       * 改完 commit 再推，链路短得多。
       */
      'if ! git clone "$SRC_URL" "$WORK/repo"; then',
      '  echo "MIRROR_ERROR=clone failed"',
      '  exit 1',
      'fi',
      'cd "$WORK/repo"',
      '# 把源仓库的所有分支都拉下来（普通 clone 默认只有默认分支的本地副本）',
      'git fetch origin "+refs/heads/*:refs/remotes/origin/*" >/dev/null 2>&1 || true',
      'git config user.email dsh-cnb@local',
      'git config user.name dsh-cnb',
      /**
       * 按用户选的核数改写 `.cnb.yml`。
       *
       * 仓��自带的 `.cnb.yml` 是原作者按自己的机器写的：实测 61 个里 36 个没写
       * `cpus`（平台按默认 8 核计费）��9 个写了 ≥8 核，最狠的 3 个写死 32 核 ——
       * 32 核跑一天就是 768 核时，等于把整月配额烧掉一半。
       *
       * 规则：用户显式选了核数才改，没选就原样保留（不擅自降配）。
       * 只动 `cpus:` 行，不碰 GPU 标签、镜像、环境变量 —— 那些改了会跑不起来。
       */
      ...(input.cpus !== undefined && input.cpus !== null
        ? [
            `echo "MIRROR_INFO=pinning cpus to ${input.cpus}"`,
            'PINNED=0',
            'for f in .cnb.yml cnb.yml; do',
            '  [ -f "$f" ] || continue',
            String.raw`  CPU_PATTERN="^([[:space:]]*)cpus:[[:space:]]*['\"]?([0-9]+([.][0-9]+)?([[:blank:]]*[cC核])?|500m)['\"]?([[:space:]]*(#.*)?)$"`,
            '  if grep -qE "$CPU_PATTERN" "$f"; then',
            String.raw`    sed -i -E "s/$CPU_PATTERN/\1cpus: ${input.cpus}\5/" "$f"`,
            '    PINNED=1',
            '  fi',
            'done',
            'if [ "$PINNED" = "1" ]; then',
            `  git add -A && git commit -m "chore: pin runner.cpus to ${input.cpus}" >/dev/null 2>&1 || true`,
            'else',
            '  echo "MIRROR_INFO=no cpus line in .cnb.yml, keeping upstream config"',
            'fi',
          ]
        : []),
      /**
       * 推**所有分支 + 所有 tag**。
       *
       * 不用 `git push --mirror`：它会把 `refs/pull/N/*` 这些平台维护的 PR
       * 引用也推过去，服务端 hook 直接拒绝（`hook declined`），整个 push 失败。
       */
      'if ! git push --all --force "$DEST" 2>&1; then',
      '  echo "MIRROR_ERROR=push branches failed"',
      '  exit 1',
      'fi',
      'if ! git push --tags --force "$DEST" 2>&1; then',
      '  echo "MIRROR_WARN=push tags failed (branches are already there)"',
      'fi',
      'echo "MIRROR_DONE=1"',
    ]
    const pad = '            '
    const body = lines.map((line) => pad + line).join('\n')
    return ['$:', '  api_trigger:', '    - stages:', '        - name: mirror', '          script: |', body, ''].join('\n')
  }

  /**
   * 用一段自定义 config 触发构建并等待结束（`writeFilesThroughBuild` 是
   * 「写文件」专用，这里要跑任意脚本，所以单开一个薄封装）。
   */
  async function writeFilesThroughBuildRaw(input) {
    const started = await client().startBuildWithConfig(input.repo, {
      branch: 'main',
      config: input.config,
      title: input.title ?? 'dsh-cnb: 克隆 CNB 仓库',
    })
    const sn = asString(started?.sn)
    if (sn === undefined) throw new CnbError('平台没有返回构建号', { body: started })
    const outcome = await waitForBuild(input.repo, sn, { timeoutMs: 300_000 })
    return { repo: input.repo, sn, buildLogUrl: started?.buildLogUrl, ...outcome }
  }

  /**
   * 部署入口：**后台执行**，立刻返回 job 号。
   *
   * 一次部署要 40 秒到几分钟（建仓库 → 写配置 → 起环境 → 等地址），
   * 其中「等地址」默认等 240 秒。同步做必然超时。
   */
  function deployTemplate(input = {}) {
    const id = startJob('deploy')
    void (async () => {
      try { finishJob(id, await deployTemplateNow(input)) } catch (error) { failJob(id, error) }
    })()
    return { accepted: true, job: id, poll: id }
  }

  async function deployTemplateNow(input = {}) {
    const owner = await currentAccountId()
    const steps = []
    const record = (id, state, detail) => {
      steps.push({ id, state, detail, at: new Date().toISOString() })
      return steps[steps.length - 1]
    }

    const template = findTemplate(input.code)
    if (template === undefined) throw new CnbError(`模板目录里没有 ${input.code}`)
    record('template', 'ok', { code: template.c, name: template.n, services: (template.s ?? []).length })

    /**
     * CNB 源码仓库条目（`kind: 'cnb-repo'`）走**克隆**，不走镜像部署。
     *
     * 它们没有镜像，正确用法是「把这个仓库变成我的」。CNB 的 OpenAPI 没有
     * 创建 fork 的接口（只有 `GET /{repo}/-/forks` 列已有的），所以用一次
     * 内联构建跑 `git clone --mirror` + `git push --mirror` 达到同样效果：
     * 连分支、tag、引用一起复制过来。
     *
     * **不消耗云原生开发核时**：整段跑在一条 `api_trigger` 构建里（几秒到几十秒��，
     * 不起 vscode 服务、不建开发环境 —— 开发核时是按环境存活时间计费的。
     * 代价只有极短的构建核时，比开一个环境便宜两个数量级。
     */
    /** 内置 DSH Agent 模板：走自己的「建仓 → 写预配置 → 起环境 → 采集免 token 链接」流程。 */
    if (template.dshTemplate === true) return deployDshTemplateNow({ template, input, record, steps, owner })
    if (template.kind === 'cnb-repo') {
      return cloneCnbRepo({ template, input, record, steps })
    }

    /**
     * 不在这里生成任何密码。
     *
     * 密码类变量的值只有一个来源：用户在面板里填。用户没填就留空，交给镜像
     * 自己的首启动流程（建号 / 用文档里的默认口令），由用户在站点上设置。
     * 替用户生成并写进仓库的 .cnb.yml，等于把一个他不知情的口令带到部署里，
     * 而且会随着仓库代码一起被看到。
     */
    const plan = planDeployment(template, { env: input.env ?? {} })
    if (plan === null) throw new CnbError(`模板 ${template.n} 没有可用的镜像，无法部署到 CNB`)
    record('plan', 'ok', {
      primary: plan.primary.name,
      previewPorts: plan.previewPorts,
      images: plan.services.map((service) => service.image),
    })
    /**
     * 判定在前，动手在后。
     *
     * `blocked`（应用容器只有源码没有镜像）直接拒绝 —— 部署出来只会起一个数据库，
     * 用户拿到的仓库看起来成功了，实际不是他要的应用。这种事越早说越好。
     * 「没有端口」只警告：容器能起来，用户补一条端口映射就能用。
     */
    const verdict = deploymentVerdict(plan)
    if (verdict.blocked === true) {
      record('verdict', 'failed', verdict.reason)
      throw new CnbError(verdict.reason, { body: { step: 'verdict', template: template.c, missingImages: verdict.missingImages } })
    }
    record('verdict', verdict.reason === null ? 'ok' : 'warn', verdict.reason ?? { previewPorts: plan.previewPorts })
    /**
     * 再探一次镜像死活。不阻断部署（探不到 ≠ 一定起不来：私有 registry、临时限流都可能），
     * 但结论必须进 steps —— 这样「环境起来了、容器没起来」时第一眼就能看到是哪一步埋下的。
     */
    const imageCheck = await probeTemplateImages(plan)
    if (!imageCheck.ok) {
      record('images', 'failed', imageCheck.note)
      throw new CnbError(imageCheck.note, { body: { step: 'images', template: template.c } })
    }
    record('images', imageCheck.unknown ? 'warn' : 'ok', { checked: imageCheck.checked, unknown: imageCheck.unknown })

    let org = asString(input.org)
    if (org === undefined) {
      const groups = await client().myGroups()
      const first = groups.map((group) => asString(group.path ?? group.name)).filter(Boolean)[0]
      if (first === undefined) throw new CnbError('这个账号没有任何组织，无法建仓库')
      org = first
    }
    record('group', 'ok', org)

    // 2) 仓库：重名就换后缀，与网关开通同一套规则 —— 用户的意图是「再开一个」。
    const explicitName = asString(input.name)
    let name = explicitName ?? repoNameFor(template)
    let repo
    const conflicts = []
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        await client().createRepo(org, {
          name,
          visibility: asString(input.visibility) ?? 'private',
          description: `由 dsh-cnb 模板市场创建：${template.n}（Zeabur 模板 ${template.c}）`,
        })
        repo = `${org}/${name}`
        record('repo', 'ok', repo)
        break
      } catch (error) {
        const conflict = error instanceof CnbError
          && (error.errcode === 10009 || /conflicts with an existing resource/i.test(message(error)))
        if (!conflict) {
          record('repo', 'failed', message(error))
          throw error
        }
        conflicts.push(name)
        if (explicitName !== undefined) {
          record('repo', 'failed', message(error))
          throw new CnbError(`${org}/${explicitName} 已经存在（errcode 10009）。换一个仓库名，或留空让插件自动生成。`)
        }
        name = `${repoNameFor(template)}-${Math.random().toString(36).slice(2, 6)}`
      }
    }
    if (repo === undefined) throw new CnbError(`连续 ${conflicts.length} 次生成的名字都已被占用，请显式指定仓库名`)

    // 3) 写入 .cnb.yml + README：仍然只能走内联构建的 checkout。
    const yml = buildDeployCnbYml({
      template,
      plan,
      cpus: normalizeMarketCpus(input.cpus),
      keepalive: asString(input.keepalive) ?? '18h',
    })
    const readme = deploymentReadme(template, plan, repo)
    let wrote
    try {
      wrote = await writeFilesThroughBuild({
        repo,
        files: [
          { path: '.cnb.yml', content: yml },
          { path: 'README.md', content: readme },
        ],
        message: `feat: deploy ${template.n} from the template market`,
      })
      const logLines = wrote.status === 'success' ? await readStageLog(repo, wrote.sn, 'stage-0') : []
      const pushed = logLines.some((line) => line.includes('SCAFFOLD_WRITTEN=1'))
      record('scaffold', wrote.status === 'success' ? 'ok' : 'failed', { sn: wrote.sn, pushed, status: wrote.status })
      if (wrote.status !== 'success') throw new CnbError(`写入 .cnb.yml 的构建没有成功（${wrote.status}）`)
    } catch (error) {
      record('scaffold', 'failed', message(error))
      rememberDeployment({ repo, org, name, owner, code: template.c, template: template.n,
        branch: 'main', failurePhase: 'scaffold', ready: false, launched: false })
      throw new CnbError(`写入部署配置失败：${message(error)}`, { body: { step: 'scaffold', repo } })
    }

    // 4) 启动：`launch: false` 只落配置不跑，给想先改再起的人。
    if (input.launch === false) {
      const finished = {
        repo,
        org,
        name,
        template: template.n,
        code: template.c,
        steps,
        plan: planSummary(plan),
        launched: false,
        credentials: plan.admin?.credentials ?? [],
        needsUserPassword: plan.admin?.needsUserPassword ?? [],
      }
      rememberDeployment({ ...finished, owner, branch: 'main' })
      return finished
    }
    let workspace
    try {
      workspace = await openEnvironment({ repo, branch: 'main' })
      record('launch', 'ok', { sn: workspace.sn, webide: workspace.webide })
    } catch (error) {
      record('launch', 'failed', message(error))
      throw new CnbError(`云原生启动失败：${message(error)}`, { body: { step: 'launch', repo } })
    }

    // 5) 采集：读 stage 日志里的 MARKET_* 标记拿预览地址。
    const harvest = await harvestDeployment({
      repo,
      sn: asString(workspace.sn),
      businessId: asString(workspace.businessId),
      ports: plan.previewPorts,
      waitMs: asNumber(input.waitMs, plan.services.length > 1 ? 480_000 : 300_000),
    })
    record('harvest', harvest.ok ? 'ok' : 'failed', harvest)

    const finished = {
      repo,
      org,
      name,
      template: template.n,
      code: template.c,
      steps,
      plan: planSummary(plan),
      launched: true,
      sn: workspace.sn,
      webide: workspace.webide ?? null,
      jumpUrl: workspace.jumpUrl ?? null,
      urls: harvest.urls,
      businessId: harvest.businessId ?? asString(workspace.businessId) ?? null,
      urlSource: harvest.urlSource ?? null,
      failures: harvest.failures ?? [],
      /**
       * 自动安装好的登录信息。空数组表示这个应用不需要安装向导。
       *
       * 与 `credentials` 的区别：那是**用户自己填的**；这里是**插件替他装好的**。
       * 用户在面板上应当直接看到「账号 / 密码」，复制即用。
       */
      installed: harvest.installed ?? null,
      setup: harvest.setup ?? null,
      verdict,
      imageCheck,
      ports: harvest.ports,
      buildLogUrl: workspace.buildLogUrl ?? `${webOrigin}/${repo}/-/build/logs/${workspace.sn}-001`,
      repoUrl: `${webOrigin}/${repo}`,
      harvest,
      ready: harvest.ok,
      /**
       * 登录信息：只有**用户自己填过**的才会出现在这里。
       *
       * 插件不生成密码，所以这里通常是空的；空的时候面板显示
       * `needsUserPassword` 那一栏，提示「这些密码请在站点上自己设置」。
       */
      credentials: plan.admin?.credentials ?? [],
      needsUserPassword: plan.admin?.needsUserPassword ?? [],
    }
    rememberDeployment({ ...finished, owner, branch: 'main' })
    return finished
  }


  // ------------------------------------------------------- 内置 DSH Agent 模板

  /**
   * `market.detail` 对内置 DSH Agent 模板的返回。
   *
   * 它没有 Zeabur 上游数据（无镜像列表、无变量、无外链），所以不走
   * `planDeployment`/`deploymentVerdict`，直接给出面板需要的字段。
   * `kind` 仍报 `template`：面板的部署按钮、`.cnb.yml` 预览等分支都按它走。
   */
  function dshDetail(template) {
    const service = {
      name: 'DSH Web',
      image: 'cnbcool/default-dev-env:latest',
      ports: [{ p: DSH_WEB_PORT, t: 'HTTP' }],
      kind: 'default-dev-env',
    }
    return {
      code: template.c,
      name: template.n,
      tags: template.g ?? [],
      deployments: template.d ?? 0,
      icon: template.ic ?? '',
      description: template.z || template.e || '',
      variables: [],
      services: [service],
      plan: { primary: 'DSH Web', previewPorts: [DSH_WEB_PORT], services: [service] },
      verdict: { deployable: true, blocked: false, reason: null, missingImages: [], noPort: false },
      deployable: true,
      imageCheck: null,
      kind: 'template',
      repo: null,
      category: template.cnbCat ?? null,
      language: null,
      forks: null,
      site: null,
      runMode: 'normal',
      suspect: false,
      cpus: { min: MARKET_CPUS_MIN, max: MARKET_CPUS_MAX, default: MARKET_CPUS_DEFAULT, choices: marketCpusChoices() },
      admin: { declared: [], recipe: null, hasAdmin: false, domainKeys: [], passwordKeys: [] },
      dsh: true,
      dshMeta: dshMeta(),
    }
  }

  /** `market.plan` 对 DSH Agent 模板的返回：给面板预览将要写进仓库的 `.cnb.yml`。 */
  async function previewDshDeployment(input, template) {
    const cpus = normalizeMarketCpus(input.cpus)
    const keepalive = asString(input.keepalive) ?? '18h'
    const models = DSH_MODELS
    return {
      code: template.c,
      name: template.n,
      plan: {
        primary: 'DSH Web',
        serviceOnly: false,
        previewPorts: [DSH_WEB_PORT],
        services: [{ name: 'DSH Web', image: 'cnbcool/default-dev-env:latest', primary: true, ports: [{ port: DSH_WEB_PORT, kind: 'HTTP' }] }],
      },
      cpus,
      keepalive,
      // 预览里的 key 是占位符：真实 key 每次部署现生成，写进仓库 .cnb.yml 的 env。
      yml: buildDshCnbYml({ key: 'dshgw_<部署时生成>', cpus, keepalive, models, defaultModel: DSH_DEFAULT_MODEL, defaultEffort: DSH_DEFAULT_EFFORT }),
      commands: [{ name: 'DSH Web', image: 'cnbcool/default-dev-env:latest', command: 'bash .market/dsh-agent/setup.sh' }],
      dsh: true,
    }
  }

  /**
   * 部署内置 DSH Agent 模板：建仓库 → 写 `.cnb.yml`/README → 起云环境 → 等 stage
   * 里的 DSH 装好并监听 → 从 stage 日志读回公开地址与固定 token → 拼免 token 链接。
   *
   * 与普通模板的差异：
   *   · 没有 docker-in-docker：DSH 直接装进默认开发环境（自带 node 24 + npm）；
   *   · 网关 key 每次部署随机生成，写进 `.cnb.yml` 的 `env.DSH_GW_KEY`；
   *   · 公网探测允许 401（DSH 根路径未登录就是 401，恰好证明鉴权在工作）；
   *   · 结果里多一个 `dsh` 对象：`url` 是带 `?token=` 的免登录链接。
   */
  async function deployDshTemplateNow({ template, input, record, steps, owner }) {
    const cpus = normalizeMarketCpus(input.cpus)
    const keepalive = asString(input.keepalive) ?? '18h'
    const models = DSH_MODELS
    const defaultModel = DSH_DEFAULT_MODEL
    const defaultEffort = DSH_DEFAULT_EFFORT

    // 1) 组织与仓库（重名就换后缀，和普通模板同一套规则）。
    let org = asString(input.org)
    if (org === undefined) {
      const groups = await client().myGroups()
      const first = groups.map((group) => asString(group.path ?? group.name)).filter(Boolean)[0]
      if (first === undefined) throw new CnbError('这个账号没有任何组织，无法建仓库')
      org = first
    }
    record('group', 'ok', org)

    const explicitName = asString(input.name)
    let name = explicitName ?? repoNameFor(template)
    let repo
    const conflicts = []
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        await client().createRepo(org, {
          name,
          visibility: asString(input.visibility) ?? 'private',
          description: '由 dsh-cnb 模板市场创建：DSH Agent（预配置 CNB 网关 + 多模型 + 推理档位 + 图片输入）',
        })
        repo = `${org}/${name}`
        record('repo', 'ok', repo)
        break
      } catch (error) {
        const conflict = error instanceof CnbError
          && (error.errcode === 10009 || /conflicts with an existing resource/i.test(message(error)))
        if (!conflict) {
          record('repo', 'failed', message(error))
          throw error
        }
        conflicts.push(name)
        if (explicitName !== undefined) {
          record('repo', 'failed', message(error))
          throw new CnbError(`${org}/${explicitName} 已经存在（errcode 10009）。换一个仓库名，或留空让插件自动生成。`)
        }
        name = `${repoNameFor(template)}-${Math.random().toString(36).slice(2, 6)}`
      }
    }
    if (repo === undefined) throw new CnbError(`连续 ${conflicts.length} 次生成的名字都已被占用，请显式指定仓库名`)

    // 2) 生成配置并写入仓库：每次部署现生成网关 key（不落本机公开文件、不进日志）。
    const key = `dshgw_${randomBytes(24).toString('base64url')}`
    const yml = buildDshCnbYml({ key, cpus, keepalive, models, defaultModel, defaultEffort })
    const readme = dshReadme({ repo, models })
    record('plan', 'ok', { primary: 'DSH Web', previewPorts: [DSH_WEB_PORT], models: models.length, defaultModel, defaultEffort, cpus })
    let wrote
    try {
      wrote = await writeFilesThroughBuild({
        repo,
        files: [
          { path: '.cnb.yml', content: yml },
          { path: 'README.md', content: readme },
          { path: '.gitignore', content: '.market/\nagent-logs/\nnode_modules/\n' },
        ],
        message: `feat: deploy ${template.n} (DSH Agent template)`,
      })
      const logLines = wrote.status === 'success' ? await readStageLog(repo, wrote.sn, 'stage-0') : []
      const pushed = logLines.some((line) => line.includes('SCAFFOLD_WRITTEN=1'))
      record('scaffold', wrote.status === 'success' ? 'ok' : 'failed', { sn: wrote.sn, pushed, status: wrote.status })
      if (wrote.status !== 'success') throw new CnbError(`写入 .cnb.yml 的构建没有成功（${wrote.status}）`)
    } catch (error) {
      record('scaffold', 'failed', message(error))
      rememberDeployment({ repo, org, name, owner, code: template.c, template: template.n,
        branch: 'main', failurePhase: 'scaffold', ready: false, launched: false })
      throw new CnbError(`写入部署配置失败：${message(error)}`, { body: { step: 'scaffold', repo } })
    }

    const planSummaryDsh = {
      primary: 'DSH Web',
      serviceOnly: false,
      wizard: null,
      previewPorts: [DSH_WEB_PORT],
      services: [{ name: 'DSH Web', image: 'cnbcool/default-dev-env:latest', primary: true, ports: [{ port: DSH_WEB_PORT, kind: 'HTTP' }] }],
      needsUserPassword: [],
      domainKeys: [],
    }
    const dshMetaBase = {
      port: DSH_WEB_PORT,
      gatewayPort: DSH_GATEWAY_PORT,
      models: [...models],
      defaultModel,
      defaultEffort,
      pinnedToken: true,
    }

    // 3) `launch: false`：只落配置，不建环境。
    if (input.launch === false) {
      const finished = {
        repo,
        org,
        name,
        template: template.n,
        code: template.c,
        steps,
        plan: planSummaryDsh,
        launched: false,
        credentials: [],
        needsUserPassword: [],
        dsh: { url: null, baseUrl: null, token: null, ...dshMetaBase },
      }
      rememberDeployment({ ...finished, owner, branch: 'main' })
      return finished
    }

    // 4) 起环境。
    let workspace
    try {
      workspace = await openEnvironment({ repo, branch: 'main' })
      record('launch', 'ok', { sn: workspace.sn, webide: workspace.webide })
    } catch (error) {
      record('launch', 'failed', message(error))
      rememberDeployment({ repo, org, name, owner, code: template.c, template: template.n,
        branch: 'main', failurePhase: 'launch', ready: false, launched: false, plan: planSummaryDsh, dsh: dshMetaBase })
      throw new CnbError(`云原生启动失败：${message(error)}`, { body: { step: 'launch', repo } })
    }

    // 5) 等 stage 装好 DSH 并采回地址 + token（装包约 1 分钟，留足 10 分钟）。
    const harvest = await harvestDeployment({
      repo,
      sn: asString(workspace.sn),
      businessId: asString(workspace.businessId),
      ports: [DSH_WEB_PORT],
      waitMs: asNumber(input.waitMs, 600_000),
      allowAuthStatus: true,
    })
    const baseUrl = harvest.urls[0] ?? derivePreviewUrls(harvest.businessId ?? asString(workspace.businessId), [DSH_WEB_PORT])[0] ?? null
    const token = harvest.dshToken ?? null
    // 没有 token 就不给「免 token 链接」——否则用户点开只会看到 401；baseUrl 仍保留供排查。
    const dshUrl = baseUrl !== null && token !== null
      ? `${baseUrl}/?token=${encodeURIComponent(token)}`
      : null
    const urls = dshUrl === null ? [] : [dshUrl]
    const dsh = {
      ...dshMetaBase,
      url: dshUrl,
      baseUrl,
      token,
    }
    // harvest 里含 token，不整包塞进 steps（steps 会显示在面板上）。
    record('harvest', harvest.ok ? 'ok' : 'failed', {
      ok: harvest.ok,
      urls: harvest.urls,
      hasToken: token !== null,
      authRequired: harvest.authRequired === true,
      failures: harvest.failures ?? [],
      reason: harvest.reason ?? null,
    })
    const finished = {
      repo,
      org,
      name,
      template: template.n,
      code: template.c,
      steps,
      plan: planSummaryDsh,
      launched: true,
      sn: workspace.sn,
      webide: workspace.webide ?? null,
      jumpUrl: workspace.jumpUrl ?? null,
      urls,
      businessId: harvest.businessId ?? asString(workspace.businessId) ?? null,
      urlSource: harvest.urlSource ?? null,
      failures: harvest.failures ?? [],
      installed: null,
      setup: null,
      verdict: { deployable: true, blocked: false, reason: null, missingImages: [], noPort: false },
      imageCheck: { checked: 0, denied: 0, unknown: 0, ok: true, rows: [], note: null },
      ports: harvest.ports,
      buildLogUrl: workspace.buildLogUrl ?? `${webOrigin}/${repo}/-/build/logs/${workspace.sn}-001`,
      repoUrl: `${webOrigin}/${repo}`,
      harvest,
      ready: harvest.ok,
      credentials: [],
      needsUserPassword: [],
      dsh,
    }
    rememberDeployment({ ...finished, owner, branch: 'main' })
    return finished
  }

  /** 面板用的精简计划：不带 shell 命令，只带「跑哪些镜像」。 */
  /**
   * 探一遍模板里每个镜像能不能拉到（只做匿名 token 交换 + 读 manifest，不下载层）。
   *
   * 为什么值得多这一次网络往返：目录抓的是 Zeabur 的公开数据，里面的镜像名会过期
   * —— 上游删包、转私有、换 registry 都不会通知任何人。一旦走到 `docker run` 才发现，
   * 代价是「建仓库 + 起环境 + 等 stage」好几分钟，换来的只是容器里一行 denied。
   *
   * 实测判据（2026-12，本机直连）：
   *   `ghcr.io/su-kaka/gcli2api`  → 403（已不可匿名拉取）
   *   `ghcr.io/cyskysky/cccc-gcli2api` → 200
   *   `library/postgres`、`weishaw/sub2api` → 200
   * 与 stage 里 `docker pull` 的结论一致，所以能在点部署之前就拦住。
   *
   * 403/404 视为「拉不到」；401/429/超时/网络错误一律「未知」而不报错 ——
   * 一个不可靠的探测比没有探测更糟（审计里 429 占 413 次，全是限流）。
   *
   * @param {ReturnType<typeof planDeployment>} plan
   */
  async function probeTemplateImages(plan) {
    const images = [...new Set(plan.services.filter((service) => !service.localBuild).map((service) => service.image))]
    if (plan.gateway && !images.includes(gatewayImage)) images.push(gatewayImage)
    const rows = await Promise.all(images.map(async (image) => {
      const parsed = normalizeImageRef(image)
      if (parsed === null) return { image, state: 'unknown', reason: '镜像地址为空' }
      const url = anonymousTokenUrl(parsed)
      if (url === null) return { image, state: 'unknown', reason: '这个 registry 没有公开的匿名令牌端点' }
      try {
        const tokenRes = await fetch(url, { signal: AbortSignal.timeout(6_000) })
        if (tokenRes.status === 403 || tokenRes.status === 404) {
          return { image, state: 'denied', reason: `镜像仓库拒绝匿名访问，HTTP ${tokenRes.status}` }
        }
        if (!tokenRes.ok) return { image, state: 'unknown', reason: `registry 回了 HTTP ${tokenRes.status}` }
        let token = ''
        try {
          const body = await tokenRes.json()
          token = typeof body.token === 'string' ? body.token : (typeof body.access_token === 'string' ? body.access_token : '')
        } catch { /* 有的 registry 返回空体，用空 token 继续问 */ }
        // 再问一次 manifest：token 通过不代表 tag 还在（实测 20 个镜像是 manifest 404）。
        const host = parsed.registry === 'docker.io' ? 'registry-1.docker.io' : parsed.registry
        const manifestRes = await fetch(`https://${host}/v2/${parsed.repository}/manifests/${parsed.tag}`, {
          headers: {
            ...(token === '' ? {} : { authorization: `Bearer ${token}` }),
            accept: 'application/vnd.oci.image.index.v1+json,application/vnd.docker.distribution.manifest.list.v2+json,application/vnd.docker.distribution.manifest.v2+json,application/vnd.oci.image.manifest.v1+json',
          },
          signal: AbortSignal.timeout(10_000),
        })
        if (manifestRes.status === 404) return { image, state: 'denied', reason: 'manifest 404（镜像或 tag 已不存在）' }
        if (manifestRes.status === 403) return { image, state: 'denied', reason: 'manifest 403（私有或已撤下）' }
        if (!manifestRes.ok) return { image, state: 'unknown', reason: `manifest HTTP ${manifestRes.status}` }
        const manifest = await manifestRes.json()
        if (Array.isArray(manifest.manifests)) {
          const platforms = manifest.manifests.map((item) => item.platform)
            .filter((item) => item?.os && item.os !== 'unknown' && item.architecture && item.architecture !== 'unknown')
          if (platforms.length && !platforms.some((item) => item.os === 'linux' && item.architecture === 'amd64')) {
            return { image, state: 'denied', reason: '镜像没有 Linux/amd64 版本' }
          }
        }
        return { image, state: 'ok', reason: null }
      } catch (error) {
        return { image, state: 'unknown', reason: message(error) }
      }
    }))
    const denied = rows.filter((row) => row.state === 'denied')
    return {
      checked: rows.length,
      denied: denied.length,
      unknown: rows.filter((row) => row.state === 'unknown').length,
      ok: denied.length === 0,
      rows,
      note: denied.length === 0
        ? null
        : '已暂停一键部署，未创建仓库。' + denied.map((row) => row.image + '（' + row.reason + '）').join('、'),
    }
  }

  /**
   * 把镜像引用拆成 `{ registry, repository, tag }`。
   * @param {string} image
   */
  function normalizeImageRef(image) {
    const raw = String(image ?? '').trim()
    if (raw === '') return null
    const body = raw.includes('@') ? raw.slice(0, raw.indexOf('@')) : raw
    const slash = body.lastIndexOf('/')
    const colon = body.lastIndexOf(':')
    const name = colon > slash ? body.slice(0, colon) : body
    const tag = raw.includes('@') ? raw.slice(raw.indexOf('@') + 1) : colon > slash ? body.slice(colon + 1) : 'latest'
    const first = name.split('/')[0]
    const explicit = name.includes('/') && /[.:]/.test(first)
    const registry = explicit ? first : 'docker.io'
    const path = explicit ? name.slice(registry.length + 1) : name
    const repository = registry === 'docker.io' && !path.includes('/') ? `library/${path}` : path
    return { registry, repository, tag }
  }

  /**
   * 某个 registry 的匿名 pull 令牌地址；不认识的返回 null（表示「不探」）。
   * @param {{ registry: string, repository: string }} ref
   */
  function anonymousTokenUrl(ref) {
    const scope = `repository:${ref.repository}:pull`
    if (ref.registry === 'ghcr.io') return `https://ghcr.io/token?scope=${encodeURIComponent(scope)}`
    if (ref.registry === 'docker.io') return `https://auth.docker.io/token?service=registry.docker.io&scope=${encodeURIComponent(scope)}`
    if (ref.registry === 'quay.io') return `https://quay.io/v2/auth?service=quay.io&scope=${encodeURIComponent(scope)}`
    if (ref.registry === 'registry.gitlab.com') return `https://gitlab.com/jwt/auth?service=container_registry&scope=${encodeURIComponent(scope)}`
    return null
  }

  function planSummary(plan) {
    return {
      primary: plan.primary.name,
      gateway: plan.gateway,
      externalService: plan.externalService,
      serviceOnly: plan.serviceOnly,
      /**
       * 安装向导需要手填的值（null 表示不需要）。
       *
       * 实测 Sub2API：它**不读** DATABASE_URL，启动后进 `/setup` 向导让你填
       * host/port/user/password/dbName。向导默认 host 是 localhost，于是报
       * `dial tcp [::1]:5432: connect: connection refused` —— 用户不知道
       * 该填容器名。这里把正确值算好给面板，照着抄即可。
       */
      wizard: plan.wizard ?? null,
      previewPorts: plan.previewPorts,
      services: plan.services.map((service) => ({
        name: service.name,
        image: service.image,
        primary: service.primary,
        ports: service.ports,
      })),
      /**
       * 部署后会需要用户自己在站点上设密码的那些变量。
       *
       * 插件不生成密码，所以这份清单是「你还有一步没做」的提醒：部署完站点
       * 起来，用户在登录页/首启动向导里设置即可。没有它，用户只会看到一个
       * 空白的登录页，不知道该输什么。
       */
      needsUserPassword: plan.admin?.needsUserPassword ?? [],
      domainKeys: (plan.admin?.injected ?? []).filter((key) => !key.startsWith('recipe:')),
    }
  }

  /**
   * 从环境 stage 日志里回收部署结果。
   *
   * 有地址不代表服务就绪。仅采集探测通过的端口，纯网络服务单独报告容器状态。
   */
  async function harvestDeployment(input, cnb = client()) {
    const repo = requireRepo(input.repo)
    const deadline = Date.now() + (input.waitMs ?? 240_000)
    let sn = asString(input.sn)
    let businessId = asString(input.businessId)
    let businessIdChecked = false
    let last = { urls: [], ports: [], portOk: [], portPending: [], failures: [], waits: [] }
    const tried = []
    while (Date.now() < deadline) {
      /**
       * 环境列表同时给两样东西：`sn`（读 stage 日志）与 `business_id`（预览域名前缀）。
       * 后者是**唯一**能在环境外拿到前缀的途径 —— `CNB_VSCODE_PROXY_URI` 只在环境里可见。
       *
       * 调用方传入的 `businessId` 可能来自**旧环境**：同一仓库里已有历史环境时，
       * `workspace/list` 里可能先命中旧行，导致 `openEnvironment` 拿到的前缀属于
       * 已关闭的旧环境 —— 公网探测于是拿到旧地址的 500，而新环境其实已经正常。
       * 有 `sn` 时以该 sn 对应的那行为准重新确认 `business_id`，确认到就纠正。
       */
      if (sn !== undefined && !businessIdChecked) {
        const list = await cnb.workspaces({ page: 1, pageSize: 20, slug: repo }).catch(() => ({ items: [] }))
        const row = list.items.find(item => item?.sn === sn && (!input.branch ||
          (item.slug === repo && item.branch === input.branch && String(item.status).startsWith('running'))))
        if (row !== undefined) {
          const fresh = asString(row?.business_id)
          if (fresh !== undefined) businessId = fresh
          businessIdChecked = !input.branch || fresh !== undefined || input.serviceOnly === true
        }
      } else if (sn === undefined && businessId === undefined) {
        const list = await cnb.workspaces({ page: 1, pageSize: 20, slug: repo }).catch(() => ({ items: [] }))
        const row = list.items.find((item) => String(item?.status ?? '').startsWith('running')) ?? list.items[0]
        sn = asString(row?.sn)
        businessId = asString(row?.business_id)
      } else if (sn === undefined) {
        const list = await cnb.workspaces({ page: 1, pageSize: 20, slug: repo }).catch(() => ({ items: [] }))
        const row = list.items.find((item) => item?.business_id === businessId)
          ?? list.items.find((item) => String(item?.status ?? '').startsWith('running'))
          ?? list.items[0]
        sn = asString(row?.sn)
      }
      if (sn !== undefined) {
        /**
         * 先看流水线有没有在 Prepare 阶段就失败（配额满 / 平台拒绝）。
         * 那种情况下 stage-0 根本是 skipped，日志永远是空的 ——
         * 继续等 MARKET_READY 只会白等满额时间，还把原因说成「模板没打出标记」。
         */
        const prepare = await detectPrepareFailure(repo, sn, cnb)
        if (prepare.failed === true) {
          return {
            ok: false,
            repo,
            sn,
            businessId: businessId ?? null,
            urls: [],
            ports: [],
            portOk: [],
            portPending: [],
            failures: [],
            reason: prepare.reason,
            prepareError: prepare.prepareError,
            stageSkipped: true,
            cause: 'prepare',
            dshToken: null,
            tried: tried.slice(-6),
          }
        }
        const lines = await readStageLog(repo, sn, 'stage-0', cnb)
        last = parseDeployMarkers(lines)
        const failures = last.failures
        const expected = new Set((input.ports ?? last.ports).map(String))
        if (last.remap && expected.size === 1 && expected.has(last.remap.from)) {
          expected.clear()
          expected.add(last.remap.to)
        }
        const live = last.portOk.filter((port) => !expected.size || expected.has(port))
        const urls = input.branch
          ? derivePreviewUrls(businessIdChecked && /^[a-z0-9-]+$/.test(businessId ?? '') ? businessId : undefined, live)
          : previewCandidates(businessId, live, last.urls)
        const reported = urls.filter((url) => last.urls.includes(url))
        tried.push({ sn, at: new Date().toISOString(), ready: last.ready === true, urls: urls.length, fromLog: reported.length })
        if (last.ready && !last.error && (!input.branch || businessIdChecked)) {
          const checkOptions = { allowAuthStatus: input.allowAuthStatus === true }
          const checks = await Promise.all(urls.map((url) => checkPreview(url, undefined, undefined, false, checkOptions)))
          const accessible = checks.filter((check) => check.ok).map((check) => check.url)
          const repairs = [...(last.repairs ?? [])]
          const actions = [...(last.actions ?? [])]
          if (checks.some((check) => check.retried)) {
            repairs.push('公网入口 · 等待网关同步后重新检查')
            actions.push({ issue: 'gateway', slow: false })
          }
          const ok = !failures.length && ((last.serviceOnly === true && input.serviceOnly !== false) || accessible.length > 0)
          return {
            ok,
            repo,
            sn,
            businessId: businessId ?? null,
            publicChecked: true,
            actions,
            cause: ok ? null : failures.length ? classifyFailure(last)
              : checks.some(check => check.retried) ? 'gateway' : 'web',
            repairs,
            unverifiedUrls: checks.filter((check) => !check.ok).map((check) => check.url),
            urls: accessible,
            ports: last.ports,
            portOk: last.portOk,
            portPending: last.portPending,
            failures,
            waits: last.waits ?? [],
            /** 自动安装完成时的账号密码（安装向导型应用）。 */
            installed: last.installed ?? null,
            setup: last.setup ?? null,
            warnings: last.warnings ?? [],
            serviceOnly: last.serviceOnly === true,
            reason: ok ? null : failures.length
              ? last.blocker ?? ('容器启动失败，请检查构建日志。涉及镜像 ' + failures.map((row) => row.image || row.service).join(', '))
              : !live.length
                ? '环境已启动，网页端口尚未响应或返回了服务器错误。请查看构建日志中的容器状态，无需重复部署。'
                : checks[0]?.reason ?? '网页端口已响应，但未取得预览地址，请刷新地址。',
            urlSource: reported.length ? 'stage-log' : (urls.length ? 'business-id' : null),
            /** DSH Agent：stage 里固定生成的登录 token（没有就不带）。 */
            dshToken: last.dshToken ?? null,
            /** 入口要求登录（DSH 根路径 401 被当作可访问时记下来，面板可提示「需登录」）。 */
            authRequired: checks.some((check) => check.authRequired === true),
            tried: tried.slice(-6),
          }
        }
        if (typeof last.error === 'string') {
          return { ok: false, repo, sn, businessId: businessId ?? null, urls: [], ports: last.ports, portOk: last.portOk, portPending: last.portPending, failures, actions: last.actions, cause: classifyFailure(last), repairs: last.repairs ?? [], reason: last.blocker ?? last.error, dshToken: last.dshToken ?? null, tried: tried.slice(-6) }
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 5_000))
    }
    return {
      ok: false,
      repo,
      sn: sn ?? null,
      businessId: businessId ?? null,
      urls: [],
      ports: last.ports ?? [],
      portOk: last.portOk ?? [],
      portPending: last.portPending ?? [],
      failures: last.failures ?? [],
      repairs: last.repairs ?? [],
      reason: sn === undefined
        ? '这个仓库还没有启动过环境'
        : `stage 还没有打出 MARKET_READY 标记（等了 ${Math.round((input.waitMs ?? 240_000) / 1000)} 秒）`,
      dshToken: last.dshToken ?? null,
      tried: tried.slice(-6),
    }
  }

  /**
   * 用环境前缀拼端口预览地址：`https://<business_id>-<port>.cnb.run`。
   * stage 没打地址时的兜底；空端口返回空数组，绝不编造。
   * @param {string | undefined} businessId
   * @param {Array<string | number> | undefined} ports
   * @returns {string[]}
   */
  function derivePreviewUrls(businessId, ports) {
    if (businessId === undefined || businessId === '') return []
    const seen = new Set()
    const out = []
    for (const raw of (Array.isArray(ports) ? ports : [])) {
      const port = Number(raw)
      if (!Number.isInteger(port) || port <= 0 || port > 65535) continue
      if (seen.has(port)) continue
      seen.add(port)
      out.push(`https://${businessId}-${port}.cnb.run`)
    }
    return out
  }


  /** 本机记一份部署清单：仓库、模板、地址、时间。地址会随环境变，所以带采集时间。 */
  let deployBook = null

  function deploymentStoreFile() {
    const home = harnessHome()
    return home === undefined ? null : joinPath(home, 'dsh-cnb', 'deployments.json')
  }

  function readDeployBook() {
    if (deployBook !== null) return deployBook
    const file = deploymentStoreFile()
    if (file === null || !existsSync(file)) {
      deployBook = { items: [] }
      return deployBook
    }
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8'))
      deployBook = Array.isArray(parsed?.items) ? { items: parsed.items } : { items: [] }
    } catch {
      // 坏文件当作空：一行 JSON 不该让整个页签打不开。
      deployBook = { items: [] }
    }
    return deployBook
  }

  function rememberDeployment(entry) {
    const book = readDeployBook()
    const kept = book.items.filter((row) => row.repo !== entry.repo || deploymentOwner(row) !== deploymentOwner(entry))
    kept.unshift({ ...entry, at: new Date().toISOString() })
    book.items = kept.slice(0, 60)
    saveDeployBook()
  }

  function deploymentOwner(row) {
    return row?.owner ?? row?.memoryOwner ?? null
  }

  function saveDeployBook() {
    const book = readDeployBook()
    const file = deploymentStoreFile()
    if (file === null) return
    try {
      mkdirSync(dirnamePath(file), { recursive: true })
      const temp = `${file}.${process.pid}.tmp`
      writeFileSync(temp, `${JSON.stringify(book, null, 1)}\n`, { mode: 0o600 })
      renameSync(temp, file)
    } catch {
      // 落盘失败不影响本次部署结论；内存里的清单仍然可读。
    }
  }

  function runningDeployment(row, environments) {
    const running = environments.filter(item => (item.slug ?? item.repo) === row.repo &&
      String(item.status).startsWith('running'))
    return running.find(item => item.sn === row.sn)
      ?? running.find(item => (item.branch ?? 'main') === (row.branch ?? 'main'))
      ?? null
  }

  const activeMarketRepairs = new Set()
  const repairCompleted = (phase) => ['verified', 'answered', 'failed', 'canceled'].includes(phase)

  async function repairTarget(input) {
    const repo = requireRepo(input.repo)
    const { owner, api: cnb } = await accountContext()
    const rows = readDeployBook().items
    const row = rows.find(item => item.repo === repo && deploymentOwner(item) === owner)
      ?? rows.find(item => item.repo === repo && deploymentOwner(item) === null)
    if (!row) throw new CnbError('当前账号的模板部署中没有这个仓库', { status: 404 })
    // 旧版部分部署没有账号信息。只有当前账号的环境列表能确认其原构建号，才允许发起修复。
    if (deploymentOwner(row) === null) {
      const listed = await cnb.workspaces({ page: 1, pageSize: 100, slug: repo })
      if (!row.sn || !listed.items.some(item => item.slug === repo && item.sn === row.sn)) {
        throw new CnbError('无法确认这条旧部署属于当前账号')
      }
    }
    if (await currentAccountId() !== owner) throw new CnbError('账号已切换，请重新打开修复面板')
    return { row, owner, cnb }
  }

  function marketRepairView(row) {
    if (!row.repair) return null
    const { phase, taskId, sn, message } = row.repair
    const npcFailed = row.repair.npcFailed || message === 'NPC 任务失败，请查看 NPC 构建日志'
    const canRecheck = !!taskId && !sn && (phase === 'answered' || (phase === 'failed' && npcFailed))
    return { ...row.repair, active: activeMarketRepairs.has(row), canRecheck }
  }

  async function marketRepairStatus(input) {
    const { row } = await repairTarget(input)
    return marketRepairView(row)
  }

  async function startMarketRepair(input) {
    const target = await repairTarget(input)
    const { row, owner } = target
    if (activeMarketRepairs.has(row) || (row.repair && !repairCompleted(row.repair.phase))) {
      return marketRepairView(row)
    }
    const feedback = repairText(input.feedback)
    if (!feedback) throw new CnbError('请描述遇到的问题')
    const previous = row.repair
    row.owner = owner
    row.repair = {
      phase: 'diagnosing',
      feedback,
      baseBranch: row.branch ?? 'main',
      branch: `dsh-repair-${randomUUID().replaceAll('-', '').slice(0, 16)}`,
      sourceSn: row.sn ?? null,
      percent: 0,
      startedAt: new Date().toISOString(),
      message: '正在收集部署诊断信息',
    }
    runMarketRepair(target, previous)
    return marketRepairView(row)
  }

  async function resumeMarketRepair(input) {
    const target = await repairTarget(input)
    const { row } = target
    if (marketRepairView(row)?.canRecheck && !activeMarketRepairs.has(row)) {
      Object.assign(row.repair, { phase: 'npc', recheck: true, message: '正在核对原 NPC 构建', reply: '' })
    }
    if (row.repair && !repairCompleted(row.repair.phase) && !activeMarketRepairs.has(row)) {
      if (row.repair.phase === 'dispatching' && !row.repair.taskId) {
        // 请求发出后服务重启，无法确认平台是否已接单。
        row.repair.phase = 'failed'
        row.repair.message = '未能确认上次派单结果。请先在 NPC 页检查该仓库是否已有任务。'
        saveDeployBook()
      } else {
        runMarketRepair(target)
      }
    }
    return marketRepairView(row)
  }

  function runMarketRepair({ row, owner, cnb }, previous) {
    activeMarketRepairs.add(row)
    saveDeployBook()
    const { repo, repair } = row
    const { baseBranch, branch, sourceSn } = repair
    const update = (patch) => {
      Object.assign(repair, patch, { updatedAt: new Date().toISOString() })
      saveDeployBook()
    }
    const checkOwner = async () => {
      if (await currentAccountId() !== owner) throw new CnbError('账号已切换，请切回原账号继续修复')
      if (!readDeployBook().items.includes(row)) throw new CnbError('部署记录已变化，请刷新模板市场')
    }
    void (async () => {
      try {
        if (!repair.taskId) {
          const lines = sourceSn ? await readStageLog(repo, sourceSn, 'stage-0', cnb) : []
          const prompt = repairPrompt(row, repair, parseDeployMarkers(lines), previous)
          await checkOwner()
          update({ phase: 'dispatching', message: '正在向部署仓库派单' })
          const task = await npcDispatchOp({
            ...REPAIR_NPC, repo, branch: baseBranch, prompt,
            title: `模板修复 ${row.code ?? ''} ${branch}`,
          }, cnb, owner)
          update({ phase: 'npc', taskId: task.id, npcBuildUrl: `${webOrigin}/${repo}/-/build/logs/${encodeURIComponent(task.sn)}` })
        }

        const deadline = Date.now() + 20 * 60_000
        while (!repair.sn) {
          await checkOwner()
          let task = npcTaskStore.get(repair.taskId)
          if (task?.owner !== owner || task?.repo !== repo || task?.npcRole !== REPAIR_NPC.npcRole) {
            throw new CnbError('无法读取原修复任务，请查看 NPC 构建日志')
          }
          const refreshed = await refreshNpcTaskRecord(task, cnb, repair.recheck === true)
          task = npcTaskStore.update(task.id, refreshed, task)
          if (!task) throw new CnbError('原任务记录已移除，请查看 NPC 构建日志')
          const steps = task.result?.commands?.length ?? 0
          const latest = task.result?.messages?.at(-1)
          update({
            phase: 'npc', recheck: false, npcFailed: task.status === 'failed',
            percent: Math.min(85, Math.max(0, Number(task.percent) || 0)),
            message: task.pollError ? repairText(task.pollError)
              : task.status === 'queued' ? 'NPC 正在排队'
              : 'NPC 正在分析和修复部署' + (steps ? ' · 已执行 ' + steps + ' 个操作' : ''),
            reply: repairText(task.result?.draft || (latest?.kind === 'tool' && latest.text), 1000),
          })
          if (npcTaskIsTerminal(task)) {
            update({ reply: repairText(task.result?.reply ?? task.result?.summary, 5000) })
            if (task.status === 'canceled') {
              update({ phase: 'canceled', message: 'NPC 任务已取消' })
              return
            }
            if (task.status !== 'succeeded') {
              const reason = repairText(task.error)
              throw new CnbError(reason ? 'NPC 任务失败 · ' + reason : 'NPC 任务失败，请查看 NPC 构建日志')
            }
            break
          }
          if (Date.now() >= deadline) {
            update({ phase: 'paused', message: 'NPC 仍在运行，可以继续跟踪本次修复' })
            return
          }
          await new Promise(resolve => setTimeout(resolve, 4000).unref())
        }

        update({ phase: 'verifying', percent: 90, message: '正在部署修复分支并检查服务' })
        if (!repair.sn) {
          const config = await cnb.fileAt(repo, '.cnb.yml', branch).catch(error => {
            if (error.status !== 404) throw error
            return null
          })
          if (!config?.text || !/MARKET_READY/.test(config.text)) {
            update({
              phase: 'answered',
              message: 'NPC 已完成，修复分支缺少可验证的部署配置。请查看回复或重新跟踪原任务。',
            })
            return
          }
          await checkOwner()
          const environment = await openEnvironment({ repo, branch }, cnb)
          if (!environment.sn || environment.sn === sourceSn) throw new CnbError('平台未返回修复分支的新构建号')
          update({
            sn: environment.sn,
            webide: environment.webide,
            jumpUrl: environment.jumpUrl,
            buildLogUrl: `${webOrigin}/${repo}/-/build/logs/${encodeURIComponent(environment.sn)}-001`,
          })
        }
        const isDsh = !!row.dsh || findTemplate(row.code)?.dshTemplate === true
        const harvest = await harvestDeployment({
          repo, sn: repair.sn, branch, waitMs: 480_000,
          allowAuthStatus: isDsh, serviceOnly: row.plan?.serviceOnly === true,
        }, cnb)
        if (!harvest.ok) {
          throw new CnbError(repairText(harvest.reason) || '修复分支未通过部署验证，请查看验证日志')
        }
        if (isDsh && (!harvest.authRequired || !harvest.dshToken)) {
          throw new CnbError('修复分支的 DSH 登录校验未通过，请查看验证日志')
        }
        await checkOwner()
        row.branch = branch
        row.sn = harvest.sn
        row.businessId = harvest.businessId
        row.harvest = harvest
        row.urls = harvest.urls
        row.ready = true
        row.launched = true
        row.ports = harvest.ports
        if (row.plan) row.plan.previewPorts = harvest.ports
        row.failures = harvest.failures
        row.urlSource = harvest.urlSource
        row.buildLogUrl = repair.buildLogUrl
        row.webide = repair.webide
        row.jumpUrl = repair.jumpUrl
        row.installed = harvest.installed ?? null
        row.setup = harvest.setup ?? null
        delete row.failurePhase
        if (isDsh) {
          const baseUrl = harvest.urls[0]
          const token = harvest.dshToken
          const url = `${baseUrl}/?token=${encodeURIComponent(token)}`
          row.dsh = { ...row.dsh, baseUrl, token, url }
          row.urls = [url]
        }
        row.at = new Date().toISOString()
        update({ phase: 'verified', percent: 100, message: harvest.serviceOnly ? '修复分支的服务已运行' : '修复分支的网页入口已验证' })
      } catch (error) {
        const moved = await currentAccountId().catch(() => null) !== owner
        update({ phase: moved ? 'paused' : 'failed', message: repairText(message(error)) })
      } finally {
        activeMarketRepairs.delete(row)
      }
    })()
  }

  /** 部署清单 + 每个环境的实时状态（有环境就查，没有就只报记录）。 */
  async function listDeployments() {
    const owner = await currentAccountId()
    const rows = readDeployBook().items.filter(row => deploymentOwner(row) === null || deploymentOwner(row) === owner)
    let listed = false
    let live = []
    try {
      const list = await client().workspaces({ page: 1, pageSize: 100 })
      listed = Array.isArray(list?.items)
      live = listed ? list.items : []
    } catch {
      live = []
    }
    const byRepo = new Map()
    for (const item of live) {
      const slug = asString(item?.slug ?? item?.repo)
      if (slug === undefined) continue
      if (!byRepo.has(slug)) byRepo.set(slug, [])
      byRepo.get(slug).push(item)
    }
    return {
      items: rows.map((row) => {
        const running = runningDeployment(row, byRepo.get(row.repo) ?? [])
        const history = previewHistory(row, running, listed)
        const dshRow = row.dsh && typeof row.dsh === 'object' ? row.dsh : null
        // 环境未运行/已重建时旧 token 链接随环境失效：清掉 url/token，保留 baseUrl 与模型信息。
        const dshLive = dshRow === null ? null : (history.ready === false ? { ...dshRow, url: null, token: null } : dshRow)
        return {
          ...row,
          ...history,
          canRepair: owner !== null && (deploymentOwner(row) === owner ||
            (deploymentOwner(row) === null && running !== null && row.sn === running.sn)),
          // DSH 的「地址」是带登录 token 的链接：环境在跑就保留它，不因 previewHistory 没带 urls 就丢；
          // 环境停了就清掉，避免面板给出一个已经打不开的链接。
          ...(dshRow === null ? {} : { dsh: dshLive, urls: dshLive.url ? [dshLive.url] : [] }),
          environment: running === null
            ? null
            : {
                sn: running.sn,
                status: running.status,
                businessId: running.business_id ?? null,
                createdAt: running.create_time ?? null,
                branch: running.branch ?? null,
              },
        }
      }),
      total: rows.length,
      file: deploymentStoreFile(),
    }
  }

  /**
   * 长任务登记表：部署 / 刷新地址改成**后台跑、立刻返回**。
   *
   * 起因：面板报「接口返回非 JSON：Socket timeout, timeout: 60000ms」。
   * 实测 `market.refresh` 在 `waitMs=30000` 时耗时 **30.3 秒**，而 `market.deploy`
   * 默认等 240 秒去采集预览地址 —— 两者都是同步阻塞在 HTTP 请求里，
   * 客户端的 60 秒超时必然先到，于是拿到一个没有响应的 socket。
   *
   * 但「等环境起好」这件事本身没错，错的是让它占用请求线程。所以：
   *   · 立即返回 `{ job, accepted: true }`，前端拿到 job 号去轮询；
   *   · 真正的活跑在后台，结果写进 registry；
   *   · 超过 15 分钟自动清理，不无限堆积。
   */
  const jobs = new Map()
  const JOB_TTL_MS = 15 * 60 * 1000

  /** @param {string} kind @returns {string} */
  function startJob(kind) {
    const id = `${kind}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
    jobs.set(id, { id, kind, state: 'running', startedAt: Date.now(), finishedAt: null, result: null, error: null })
    // 顺手清掉过期记录
    for (const [key, job] of jobs) {
      if (job.finishedAt !== null && Date.now() - job.finishedAt > JOB_TTL_MS) jobs.delete(key)
    }
    return id
  }

  /** @param {string} id @param {unknown} result */
  function finishJob(id, result) {
    const job = jobs.get(id)
    if (job === undefined) return
    jobs.set(id, { ...job, state: 'done', finishedAt: Date.now(), result })
  }

  /** @param {string} id @param {unknown} error */
  function failJob(id, error) {
    const job = jobs.get(id)
    if (job === undefined) return
    jobs.set(id, { ...job, state: 'failed', finishedAt: Date.now(), error: message(error) })
  }

  /** @param {string} id */
  function jobView(id) {
    const job = jobs.get(id)
    if (job === undefined) return null
    return {
      id: job.id,
      kind: job.kind,
      state: job.state,
      startedAt: job.startedAt,
      finishedAt: job.finishedAt,
      elapsedMs: (job.finishedAt ?? Date.now()) - job.startedAt,
      result: job.result,
      error: job.error,
    }
  }

  /**
   * 重新采集一个已部署仓库的地址（环境重建后前缀会变）。
   *
   * **后台执行**：这个动作要等 stage 日志出现新的地址，实测 30 秒起步，
   * 同步返回必然撞上客户端 60 秒超时。所以立刻给出 job 号，前端轮询。
   */
  function refreshDeployment(input) {
    requireRepo(input.repo)
    const id = startJob('refresh')
    void (async () => {
      try { finishJob(id, await refreshDeploymentNow(input)) } catch (error) { failJob(id, error) }
    })()
    return { accepted: true, job: id, poll: id }
  }

  /** 真正干活的那一半（后台跑，不在请求线程上）。 */
  async function refreshDeploymentNow(input) {
    const repo = requireRepo(input.repo)
    /**
     * 端口与前缀从部署记录里取：这个动作常在「stage 早就跑完」之后才被点，
     * 那时日志里没有可读标记，但记录里留着当初的端口 —— 有端口 + 前缀就能
     * 重新拼出地址，不必为了一个会变的前缀重新部署一次。
     */
    const owner = await currentAccountId()
    const known = readDeployBook().items.find(item => item.repo === repo &&
      (deploymentOwner(item) === null || deploymentOwner(item) === owner))
    const knownSn = known?.sn
    let sn = asString(input.sn) ?? asString(knownSn)
    let businessId = asString(input.businessId) ?? (sn === known?.sn ? asString(known?.businessId) : undefined)
    const repair = []
    if (known) {
      const list = await client().workspaces({ page: 1, pageSize: 100, slug: repo }).catch(() => null)
      const running = runningDeployment(known, list?.items ?? [])
      if (list && !running) {
        return {
          ok: false, repo, urls: [],
          reason: '环境未运行，旧预览地址已失效。',
          // DSH 记录：保留模型等元信息，只把过期链接清掉（面板据此提示刷新/重建）。
          ...(known?.dsh && typeof known.dsh === 'object'
            ? { dsh: { ...known.dsh, url: null, baseUrl: known.dsh.baseUrl ?? null, token: null } }
            : {}),
        }
      }
      if (running && (running.sn !== sn || running.business_id !== businessId)) {
        sn = asString(running.sn)
        businessId = asString(running.business_id)
        repair.push('环境已变化 · 重新采集当前入口')
      }
    }
    const harvest = await harvestDeployment({
      repo,
      sn,
      businessId,
      ports: known?.plan?.previewPorts ?? known?.ports,
      waitMs: asNumber(input.waitMs, 30_000),
      // DSH 的根路径未登录回 401，那是「鉴权在工作」而不是「打不开」。
      allowAuthStatus: known?.dsh !== undefined,
    })
    harvest.repairs = [...repair, ...(harvest.repairs ?? [])]
    const row = known
    if (await currentAccountId() !== owner) throw new CnbError('账号已切换，请刷新部署记录')
    if (row !== undefined && readDeployBook().items.includes(row) && row.sn === knownSn) {
      const previousToken = harvest.sn === row.sn ? row.dsh?.token : null
      row.harvest = harvest
      row.ready = harvest.ok
      row.urls = harvest.urls
      row.ports = harvest.ports.length > 0 ? harvest.ports : (row.ports ?? [])
      row.sn = harvest.sn
      row.businessId = harvest.businessId ?? null
      row.urlSource = harvest.urlSource ?? null
      row.failures = harvest.failures ?? []
      if (row.dsh && typeof row.dsh === 'object') {
        const token = harvest.dshToken ?? previousToken ?? null
        const baseUrl = harvest.urls[0] ?? row.dsh.baseUrl ?? null
        const url = baseUrl !== null && token !== null ? `${baseUrl}/?token=${encodeURIComponent(token)}` : null
        row.dsh = { ...row.dsh, url, baseUrl, token }
        row.urls = url === null ? [] : [url]
      }
      row.at = new Date().toISOString()
      saveDeployBook()
    }
    return { repo, ...harvest, dsh: row?.dsh ?? null }
  }

  /** 预览一份配置：不建仓库、不启动，只给人看会写进去的 .cnb.yml。 */
  async function previewDeployment(input = {}) {
    const template = findTemplate(input.code)
    if (template === undefined) throw new CnbError(`模板目录里没有 ${input.code}`)
    if (template?.dshTemplate === true) return previewDshDeployment(input, template)
    const plan = planDeployment(template, { env: input.env ?? {} })
    if (plan === null) throw new CnbError(`模板 ${template.n} 没有可用的镜像`)
    return {
      code: template.c,
      name: template.n,
      plan: planSummary(plan),
      cpus: normalizeMarketCpus(input.cpus),
      yml: buildDeployCnbYml({
        template,
        plan,
        cpus: normalizeMarketCpus(input.cpus),
        keepalive: asString(input.keepalive) ?? '18h',
      }),
      commands: plan.services.map((service) => ({ name: service.name, image: service.image, command: service.command })),
    }
  }

  /** @param {Record<string, any>} template @param {ReturnType<typeof planDeployment>} plan @param {string} repo */
  function deploymentReadme(template, plan, repo) {
    const rows = plan.services
      .map((service) => `| ${service.primary ? '**主服务**' : '侧车'} | ${service.name} | \`${service.image}\` | ${service.ports.map((port) => port.port).join(', ') || '—'} |`)
      .join('\n')
    return `# ${template.n}

由 [dsh-cnb](https://github.com/useragent-1/dsh-cnb) 模板市场部署到 CNB 云仓库 \`${repo}\`。

来源：Zeabur 模板 \`${template.c}\`（https://zeabur.com/zh-CN/templates/${template.c}）。

${template.z || template.e || ''}

## 跑什么

| 角色 | 容器 | 镜像 | 端口 |
| --- | --- | --- | --- |
${rows}
${plan.externalService ? '另需外部服务：' + plan.externalService + '。' : ''}
${plan.gateway ? `
## CNB 本地模型

应用通过 Docker 内网 ${plan.gateway.url} 使用 OpenAI Chat Completions，默认模型为 ${plan.gateway.model}。
可选模型：${plan.gateway.models.join('、')}。运行时由 CNB 注入凭据，调用消耗组织 AI 额度。
如果应用需要手动选择供应商，请选 OpenAI 兼容接口。网关不提供嵌入、语音或图像生成接口。
` : ''}
${formatCredentialBlock(plan.admin?.credentials ?? [], { needsUserPassword: plan.admin?.needsUserPassword ?? [] })}

## 怎么改

编辑仓库根目录的 \`.cnb.yml\`：镜像、端口、环境变量都在里面。改完提交，然后
重新启动云原生开发环境，stage 会按新配置重建容器。

## 数据在哪

每个容器把数据目录挂在 \`/workspace/.data/<容器名>\`。\`/workspace\` 是仓库
checkout，会随环境保留；容器自己的 \`/var/lib/...\` 会随容器消失。

## 地址

业务端口经 CNB 端口预览对外（\`https://<prefix>-<port>.cnb.run\`）。前缀属于当前
环境，环境重建就会变 —— 地址请在 dsh 的「模板市场」页点「刷新地址」重新采集，
不要在别处硬编码。

## 端口清单

${plan.previewPorts.map((port) => `- \`${port}\``).join('\n')}
`
  }

  // ------------------------------------------------------------------ routes

  /** @param {import('node:http').ServerResponse} response @param {number} status @param {unknown} payload */
  function sendJson(response, status, payload) {
    response.writeHead(status, {
      'cache-control': 'no-store',
      'content-type': 'application/json; charset=utf-8',
    })
    response.end(JSON.stringify(payload))
  }

  /** @param {import('node:http').IncomingMessage} request @param {number} [limit] */
  async function readBody(request, limit = 256 * 1024) {
    const chunks = []
    let size = 0
    for await (const chunk of request) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      size += buffer.length
      if (size > limit) throw new CnbError('请求体过大')
      chunks.push(buffer)
    }
    const text = Buffer.concat(chunks).toString('utf8').trim()
    if (text === '') return {}
    try {
      return JSON.parse(text)
    } catch {
      throw new CnbError('请求体不是合法 JSON')
    }
  }

  /** @param {import('node:http').IncomingMessage} request */
  function assertTrusted(request) {
    const host = String(request.headers.host ?? '').toLowerCase()
    const origin = String(request.headers.origin ?? '').toLowerCase()
    if (origin !== '' && origin !== 'null') {
      let originHost = ''
      try {
        originHost = new URL(origin).host
      } catch {
        throw new CnbError('来源不合法', { status: 403 })
      }
      // Desktop/WebView shell may carry dsh-app:// origin while the request is
      // forwarded with the real Host header; the connection fence already
      // validated trusted hosts, so do not reject that scheme here.
      if (origin.startsWith('dsh-app://')) return
      if (originHost !== host) throw new CnbError('跨站请求被拒绝', { status: 403 })
    }
    const site = String(request.headers['sec-fetch-site'] ?? '').toLowerCase()
    if (site === 'cross-site') throw new CnbError('跨站请求被拒绝', { status: 403 })
  }

  /**
   * Handle one `/dsh-cnb/api/<op>` request (legacy webServer prefix route).
   * Shared with the `/api/dsh-cnb.<op>` connection.fetch exact route so Web,
   * reverse-proxy-prefixed mounts and the Desktop shell behave identically.
   */
  async function handleDshCnbApi(request, op, input) {
    const operation = decodeURIComponent(op)
    if (operation.startsWith('vpn.') && request.method !== 'POST') {
      throw new CnbError('VPN 接口需要 POST', { status: 405 })
    }
    if (operation.startsWith('assistant.') && request.method !== 'POST') {
      throw new CnbError('助理接口需要 POST', { status: 405 })
    }
    if (operation.startsWith('market.repair') && request.method !== 'POST') {
      throw new CnbError('NPC 修复接口需要 POST', { status: 405 })
    }
    const result = await runOperation(operation || 'status', input)
    return result
  }

  ctx.inject(['webServer'], (host) => {
    host.effect(() => {
      const disposers = []
      const register = (path, handler) => {
        try {
          disposers.push(host.webServer.register({ kind: 'prefix', path, handler }))
        } catch (error) {
          console.warn(`[dsh-cnb] route ${path}: ${message(error)}`)
        }
      }

      register('/dsh-cnb/api', async (request, response) => {
        try {
          assertTrusted(request)
          if (request.method === 'OPTIONS') {
            response.writeHead(204, { 'cache-control': 'no-store' })
            response.end()
            return
          }
          const url = new URL(request.url ?? '/dsh-cnb/api', `http://${request.headers.host ?? 'localhost'}`)
          const op = url.pathname.replace(/^\/dsh-cnb\/api\/?/, '').replace(/\/+$/, '')
          const input = request.method === 'GET' ? {} : await readBody(request)
          const result = await handleDshCnbApi(request, op, { ...Object.fromEntries(url.searchParams), ...input })
          sendJson(response, 200, { ok: true, result })
        } catch (error) {
          const status = error instanceof CnbError && typeof error.status === 'number' ? error.status : 400
          sendJson(response, status === 200 ? 400 : status, { ok: false, error: message(error) })
        }
      })



      return () => {
        for (const dispose of disposers.reverse()) {
          try {
            dispose()
          } catch {
            /* the fibre is going away anyway */
          }
        }
      }
    }, 'dsh-cnb: panel routes')
  })

  /**
   * Cross-client API route under DSH's shared `/api` channel.
   *
   * `connection.fetch.register` exact routes are dispatched by every carrier
   * (browser, reverse-proxy prefix, Desktop shell) after Connection has done
   * Host/Origin fence + cookie/token authentication + owner-only check. The
   * path must be a single segment under `/api`, so the op name is embedded
   * as `/api/dsh-cnb.<op>`; the browser client resolves this document-relative
   * against `document.baseURI` (see client.js apiBase()).
   *
   * Registration is optional: in headless profiles without a Connection
   * service the legacy `/dsh-cnb/api` prefix webServer route remains available.
   */
  ctx.inject(['connection'], (scope) => {
    if (typeof scope.connection?.fetch?.register !== 'function') return
    scope.effect(() => scope.connection.fetch.register({
      path: '/api/dsh-cnb.api',
      methods: ['GET', 'POST', 'OPTIONS'],
      requestBody: 'buffered',
      fetch: async (request) => {
        try {
          const url = new URL(request.url, 'http://localhost')
          if (request.method === 'OPTIONS') {
            return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } })
          }
          const op = url.searchParams.get('op') ?? ''
          const query = Object.fromEntries(url.searchParams)
          delete query.op
          let body = {}
          if (request.method !== 'GET' && request.method !== 'HEAD') {
            const text = (await request.text()).trim()
            if (text !== '') {
              try {
                body = JSON.parse(text)
              } catch {
                throw new CnbError('请求体不是合法 JSON')
              }
            }
          }
          const result = await handleDshCnbApi(request, op, { ...query, ...body })
          return Response.json(
            { ok: true, result },
            { headers: { 'cache-control': 'no-store' } },
          )
        } catch (error) {
          const status = error instanceof CnbError && typeof error.status === 'number' ? error.status : 400
          return Response.json(
            { ok: false, error: message(error) },
            { status: status === 200 ? 400 : status, headers: { 'cache-control': 'no-store' } },
          )
        }
      },
    }), 'dsh-cnb: api exact fetch route')
  })

  // ------------------------------------------------------------------- tools

  // ------------------------------------------------------------------- tools

  /**
   * 工具注册必须**等 `tools` 服务就绪**，不能用 `ctx.get('tools')` 同步取。
   *
   * 实测：web profile 下 tools 恰好已经在了，所以同步取也能work；headless 下取到
   * undefined，于是整段注册被跳过 —— 插件挂载成功、配置正常，但一个 cnb 工具都
   * 没有，模型只能回答「没有 cnb 开头的工具」。这种「装上了但没生效」最难查。
   *
   * 同一个文件里 `webServer` 早就是走 ctx.inject 的，这里对齐它。
   */
  ctx.inject(['tools'], (host) => {
    // 必须走 host.tools：`ctx.tools` 在 inject 回调里拿不到（它会报
    // "cannot get property register without inject"）。host 是注入后的上下文。
    const toolRegistry = host.tools
    const textOutput = {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
      }
      /** @param {string} toolName @param {string} description @param {Record<string, unknown>} parameters @param {(input: any) => Promise<unknown>} execute */
      const register = (toolName, description, parameters, execute) => {
        try {
          toolRegistry.register({
            name: toolName,
            description,
            parameters: { type: 'object', additionalProperties: false, ...parameters },
            output: textOutput,
            async execute(args) {
              try {
                return await execute(args ?? {})
              } catch (error) {
                return { ok: false, error: message(error) }
              }
            },
          })
        } catch (error) {
          console.warn(`[dsh-cnb] tool ${toolName}: ${message(error)}`)
        }
      }

      register(
        'cnb_status',
        '查看 dsh-cnb 的登录状态：当前 CNB 账号、令牌有效期、是否存在待扫码会话。',
        { properties: {} },
        () => status(),
      )
      register(
        'cnb_login_begin',
        '开始 CNB 扫码登录，返回扫码票据 URL 与可直接渲染的二维码 SVG path。用户在手机微信扫码确认后，用 cnb_login_poll 完成登录并自动保存访问令牌。',
        { properties: {} },
        async () => {
          const view = await beginLogin()
          return { ...view, qr: qrSvgPath(view.ticketUrl, { scale: 6, margin: 4 }) }
        },
      )
      register(
        'cnb_login_poll',
        '轮询 CNB 扫码状态一次。confirmed 时插件已自动创建并保存访问令牌（无需再传令牌）。',
        { properties: {} },
        () => pollLogin(),
      )
      register(
        'cnb_login_scopes',
        '列出 CNB 可授权的权限项及其级别。CNB 的授权范围必须写成 <group>-<code>:<level>；不带级别的名字会被服务端丢弃，签出的令牌将没有任何权限。',
        { properties: {} },
        async () => {
          const table = await fetchScopeTable({ web: webOrigin })
          return {
            grantable: table.length,
            full: fullScopes(table),
            plugin: pluginScopes(table),
          }
        },
      )
      register(
        'cnb_accounts',
        '列出本机已保存的 CNB 账户：哪个是当前账户、各自的令牌与会话状态、最近使用时间。返回的都是元数据，不含令牌。',
        { properties: {} },
        () => listAccounts(),
      )
      register(
        'cnb_account_switch',
        '把某个已保存的 CNB 账户切成当前账户，后续所有 cnb_* 调用与网关都用它。无需重新扫码；令牌已过期时会用该账户自己的会话自动重签。',
        {
          properties: { id: { type: 'string', description: '账户 id，取自 cnb_accounts 的返回' } },
          required: ['id'],
        },
        (input) => switchAccount(input),
      )
      register(
        'cnb_account_rename',
        '给已保存的 CNB 账户改一个便于区分的名字；传空字符串恢复自动生成的名字。',
        {
          properties: {
            id: { type: 'string', description: '账户 id' },
            label: { type: 'string', description: '新的名字，留空则恢复默认' },
          },
          required: ['id'],
        },
        (input) => renameAccount(input),
      )
      register(
        'cnb_account_remove',
        '从本机删除一个已保存的 CNB 账户。删除的是当前账户时会自动切换到最近使用的另一个账户；删掉最后一个等于退出登录。',
        {
          properties: { id: { type: 'string', description: '账户 id' } },
          required: ['id'],
        },
        (input) => removeAccount(input),
      )
      register(
        'cnb_repos',
        '列出当前账号可访问的 CNB 仓库，附带每个仓库已有的云原生开发环境。',
        {
          properties: {
            search: { type: 'string', description: '按仓库名过滤' },
            page: { type: 'integer', minimum: 1 },
            pageSize: { type: 'integer', minimum: 1, maximum: 100 },
          },
        },
        (input) => listRepositories(input),
      )
      register(
        'cnb_repo_status',
        '查询单个 CNB 仓库的详细状态：仓库元信息、最近构建、云原生开发环境列表，以及 .cnb/settings.yml 里配置的开发按钮。',
        { properties: { repo: { type: 'string', description: 'group/name' } }, required: ['repo'] },
        (input) => repositoryStatus(input),
      )
      register(
        'cnb_repo_create',
        '在指定组织下创建 CNB 仓库。',
        {
          properties: {
            slug: { type: 'string', description: '组织路径，例如 your-org' },
            name: { type: 'string', description: '仓库名' },
            visibility: { type: 'string', enum: ['public', 'private', 'secret'] },
            description: { type: 'string' },
          },
          required: ['slug', 'name'],
        },
        (input) => createRepository(input),
      )
      register(
        'cnb_repo_delete',
        '删除 CNB 仓库及其全部数据；必须显式传 confirm: true。',
        {
          properties: {
            repo: { type: 'string', description: 'group/name' },
            confirm: { type: 'boolean', description: '必须为 true 才执行删除' },
          },
          required: ['repo', 'confirm'],
        },
        (input) => deleteRepository(input),
      )
      register(
        'cnb_repos_delete',
        '批量删除 CNB 仓库。两种定位方式：repos 显式列出，或 filter 按条件（前缀 / 搜索 / 只要网关仓库）。'
          + '必须显式传 confirm: true 才会真的删；不传时是预演，只返回会删哪些。'
          + '无条件删除整个账号的仓库不可用 —— 那等于误操作，请用 repos 逐个列出。'
          + '正在承载云网关的仓库、以及 dsh 自己所在的仓库永远被跳过。',
        {
          properties: {
            repos: { type: 'array', items: { type: 'string' }, description: '要删的仓库路径列表，例如 ["org/a","org/b"]' },
            filter: {
              type: 'object',
              description: '按条件选仓库（与 repos 二选一）',
              properties: {
                prefix: { type: 'string', description: '仓库名前缀' },
                search: { type: 'string', description: '路径包含的字符串' },
                gatewayOnly: { type: 'boolean', description: '只要本插件自动建的网关仓库' },
              },
            },
            confirm: { type: 'boolean', description: '必须为 true 才执行；不传＝只预演' },
            dryRun: { type: 'boolean', description: '强制预演，即使传了 confirm' },
            stopEnvironments: { type: 'boolean', description: '删之前先停掉仍在跑的环境，默认 true' },
            limit: { type: 'integer', description: '单次最多删多少个，默认 50' },
          },
        },
        (input) => deleteRepositories(input ?? {}),
      )
      register(
        'cnb_cleanup_status',
        '查看「云网关仓库自动清理」的当前状态：设置、保护名单（正在承载网关的仓库）、'
          + '上次自动清理与上次批量删除的结果、本进程内定时器是否在跑。',
        { properties: {} },
        async () => cleanupStatus(),
      )
      register(
        'cnb_cleanup_settings',
        '读写自动清理设置：enabled（默认关闭）、maxAgeHours（默认 24）、keep（永不删的仓库）、'
          + 'intervalMinutes、dryRun、environments/envScope/envMaxAgeHours（环境记录那条）。'
          + '注意：清理范围固定为「本插件建的云网关仓库」，且环境还开着的仓库永远不动 —— 这两条不是配置项。'
          + '写入后会立刻按新设置重排进程内定时器。',
        {
          properties: {
            enabled: { type: 'boolean', description: '是否开启自动删除；默认 false' },
            // 范围不是配置项：自动清理只碰云网关仓库（见 lib/cleanup.js 的模块注释）。
            maxAgeHours: { type: 'integer', description: '超过这么多小时没活动才算「不用了」，默认 24' },
            keep: { type: 'array', items: { type: 'string' }, description: '永不删除的仓库路径' },
            intervalMinutes: { type: 'integer', description: '检查间隔，默认 30' },
            // 「删还有环境在跑的」已移除：环境开着就受保护，不可绕过。
            dryRun: { type: 'boolean', description: '只记录计划不真删' },
          },
        },
        (input) => operations['cleanup.settings'](input ?? {}),
      )
      register(
        'cnb_cleanup_cycle',
        '立刻跑一轮自动清理：挑出「本插件建的、超过 maxAgeHours 没活动的、环境已关闭、不是正在承载网关的」仓库并删除。'
          + '自建仓库永不在候选内。设置里 enabled=false 时只返回计划不删；传 force: true 则无视 enabled 强制执行（保护规则不变）。',
        {
          properties: {
            force: { type: 'boolean', description: '无视 enabled 强制执行' },
            dryRun: { type: 'boolean', description: '只出计划，不删' },
          },
        },
        (input) => cleanupCycle(input ?? {}),
      )
      register(
        'cnb_cleanup_environments',
        '清掉已结束的云原生开发环境记录（「开发环境」列表越来越长的那个问题）。'
          + '运行中的环境永远不动，受保护仓库下的记录也不动。默认清 7 天前结束的；'
          + '传 dryRun 只看清单。与仓库清理是两条独立开关 —— 这个默认开着。',
        {
          properties: {
            dryRun: { type: 'boolean', description: '只出清单，不真删' },
            envScope: { type: 'string', enum: ['closed', 'all'], description: 'closed（默认）：只清已结束的；all：连别的状态也清（运行中的仍然不动）' },
            envMaxAgeHours: { type: 'integer', description: '结束多久之后才清，默认 2 小时；运行中的永远不动' },
            environments: { type: 'boolean', description: '顺手把「是否开启」也写进设置' },
          },
        },
        (input) => environmentCleanup(input ?? {}),
      )
      register(
        'cnb_cleanup_setup',
        '生成「dsh 不在跑时也能自动清理」的 .cnb.yml crontab 片段，并说明要配哪个 secret。',
        {
          properties: {
            repo: { type: 'string', description: 'dsh 自己所在的仓库 group/name' },
            intervalMinutes: { type: 'integer' },
          },
        },
        (input) => cleanupSetup(input ?? {}),
      )
      register(
        'cnb_workspaces',
        '列出当前账号的云原生开发环境，可按仓库或状态过滤。',
        {
          properties: {
            repo: { type: 'string', description: 'group/name，可选' },
            status: { type: 'string', enum: ['running', 'closed'] },
          },
        },
        (input) => listWorkspaces(input),
      )
      register(
        'cnb_workspace_open',
        '启动（或复用）仓库的云原生开发环境，等价于点击仓库页的开发按钮，返回 WebIDE 地址或启动页。',
        {
          properties: {
            repo: { type: 'string', description: 'group/name' },
            branch: { type: 'string' },
          },
          required: ['repo'],
        },
        (input) => openEnvironment(input),
      )
      register(
        'cnb_workspace_control',
        '停止或删除一个云原生开发环境。action=stop 关闭，action=delete 彻底删除。给 repo 时停止可改走仓库级流水线停止，只需要 repo-cnb-trigger 权限。',
        {
          properties: {
            action: { type: 'string', enum: ['stop', 'delete'] },
            repo: { type: 'string', description: 'group/name；停止环境时用于仓库级回退' },
            sn: { type: 'string' },
            pipelineId: { type: 'string' },
          },
          required: ['action'],
        },
        (input) => (input.action === 'delete' ? removeEnvironment(input) : closeEnvironment(input)),
      )
      register(
        'cnb_market',
        '浏览模板市场：按名字/标签/描述搜索，或取某个模板的详情与部署计划。含 1 个内置「DSH Agent」模板（code=DSH-AGENT）：一键部署预配置好的 DSH Web（CNB 网关 + 多模型 + 推理档位 + 图片输入，部署后给免 token 的打开链接）。',
        {
          properties: {
            q: { type: 'string', description: '搜索词：模板名、标签或描述里的词' },
            tag: { type: 'string', description: '按标签筛，例如 AI / CMS / Database；all 表示不筛' },
            code: { type: 'string', description: '给了 code 就返回该模板的详情与部署计划，忽略 q/tag' },
            page: { type: 'number' },
            pageSize: { type: 'number' },
            refresh: { type: 'boolean', description: '回源 Zeabur 刷新目录（默认用插件内置快照）' },
          },
        },
        async (input) => {
          if (typeof input.code === 'string' && input.code.trim() !== '') {
            return operations['market.detail'](input)
          }
          return operations['market.list'](input)
        },
      )
      register(
        'cnb_market_deploy',
        '把一个模板部署到 CNB 云仓库：建仓库 → 写 .cnb.yml → 云原生启动 → 从 stage 日志采集地址。内置「DSH Agent」模板（code=DSH-AGENT）会安装并配置好 DSH Web，结果里的 dsh.url 是免 token 直接打开的链接。launch=false 只落配置不启动。',
        {
          properties: {
            code: { type: 'string', description: '模板 code，取自 cnb_market 的结果' },
            org: { type: 'string', description: '组织，省略用账号第一个' },
            name: { type: 'string', description: '仓库名，省略按模板名自动生成' },
            cpus: {
              type: 'number',
              minimum: MARKET_CPUS_MIN,
              maximum: MARKET_CPUS_MAX,
              description: '环境核数，内存 = cpus × 2GB，默认 ' + MARKET_CPUS_DEFAULT + '；0.5 核需要节点支持，CNB amd64 支持 1~64 任意整数（官方档位 1/2/4/8/16/32/64），arm64 上限 16',
            },
            keepalive: { type: 'string', description: '环境保活时长，默认 18h' },
            env: { type: 'object', description: '模板变量：键值对，写进容器环境变量' },
            launch: { type: 'boolean', description: 'false = 只写配置不启动环境' },
            waitMs: { type: 'number', description: '等待就绪标记的毫秒数，默认 240000' },
          },
          required: ['code'],
        },
        (input) => deployTemplate(input),
      )
      register(
        'cnb_market_deployments',
        '列出从模板市场部署过的仓库，带实时环境状态；给 repo 则重新采集该仓库的端口预览地址（环境重建后前缀会变）。',
        {
          properties: {
            repo: { type: 'string', description: '给了就刷新这一个仓库的地址' },
            sn: { type: 'string' },
            waitMs: { type: 'number' },
          },
        },
        (input) => (typeof input.repo === 'string' && input.repo.trim() !== ''
          ? refreshDeployment(input)
          : listDeployments()),
      )
      register(
        'cnb_usage',
        '读取当前账号各组织的月度用量与额度（构建核时、开发核时、GPU、Git、对象存储、AI Credits）。',
        {
          properties: {
            slug: { type: 'string', description: '组织路径，省略则返回全部组织' },
            month: { type: 'string', description: 'YYYYMM，省略为当月' },
          },
        },
        (input) => usage(input),
      )
      register(
        'cnb_token_doctor',
        '诊断当前 CNB 令牌实际能做什么：逐个探测身份、仓库、用量、工作区接口，指出缺哪个权限项，并按需要重新申请全权限令牌的步骤。',
        { properties: {} },
        async () => diagnoseToken(),
      )
      register(
        'cnb_gateway_probe',
        '用仓库自带的 CNB AI 网关（OpenAI 兼容、仅流式）做一次真实调用，确认模型可用。',
        {
          properties: {
            repo: { type: 'string', description: 'group/name' },
            model: { type: 'string' },
            prompt: { type: 'string' },
          },
          required: ['repo'],
        },
        (input) => gatewayProbe(input),
      )
      register(
        'cnb_gateway_configure',
        '把仓库的 CNB AI 网关一键写入 dsh 的 llm-pi-ai 配置（provider 路由 + 模型目录），可同时设为默认模型。令牌由插件自己的凭证记录提供，不需要明文写进配置。',
        {
          properties: {
            repo: { type: 'string', description: '提供网关的仓库，例如 group/name' },
            route: { type: 'string', description: 'provider 路由名，默认 cnb-gateway' },
            model: { type: 'string', description: '默认模型 id' },
            makeDefault: { type: 'boolean', description: '是否同时设为 dsh 默认模型' },
          },
          required: ['repo'],
        },
        (input) => configureGateway(input),
      )
      register(
        'cnb_cloud_gateway',
        '全自动开通一条「云环境自己托管的 AI 网关」：建仓库 → 写入零依赖网关脚手架 → 云原生启动 → 从环境 stage 日志采集对外地址与 key → 本机校验 → 写进 dsh 的 llm-pi-ai（provider 路由 cnb-gateway）。'
          + '为什么必须这样：CNB 网关只接受流水线令牌，而该令牌与仓库、与管道生命周期绑定，拿到别的机器上会被网络策略拦下（10412），所以代理只能跑在云环境里、经端口预览域名对外。'
          + '支持流式转发与非流式响应聚合。CNB 返回 11288 或 11128 时提示检查接入权限。',
        {
          properties: {
            org: { type: 'string', description: '组织路径；省略则用账号第一个组织' },
            name: { type: 'string', description: '仓库名；省略则用 dsh-gateway-<日期>-<时间>' },
            visibility: { type: 'string', enum: ['public', 'private', 'secret'], description: '默认 private' },
            description: { type: 'string' },
            image: { type: 'string', description: '云开发镜像；省略用平台默认' },
            models: { type: 'array', items: { type: 'string' }, description: '要曝光的模型 id 列表' },
            port: { type: 'integer', description: '云网关监听端口，默认 8794' },
            cpus: { type: 'number', minimum: MARKET_CPUS_MIN, maximum: MARKET_CPUS_MAX, description: '支持 0.5 或整数核，半核需要节点支持。环境核数，内存 = cpus × 2GB；默认 2（2 核 4G），别再吃平台默认档' },
            route: { type: 'string', description: 'provider 路由名，默认 cnb-gateway' },
            makeDefault: { type: 'boolean', description: '是否同时设为 dsh 默认模型，默认 true' },
            waitMs: { type: 'integer', description: '等待环境打出就绪标记的毫秒数，默认 240000' },
          },
        },
        (input) => operations['cloud.provision'](input),
      )
      register(
        'cnb_cloud_gateway_harvest',
        '重新从云端环境的 stage 日志采集网关地址与 key（环境重启、或首次采集超时后用）。',
        { properties: { repo: { type: 'string' }, sn: { type: 'string' }, waitMs: { type: 'integer' } }, required: ['repo'] },
        (input) => operations['cloud.harvest'](input),
      )
      register(
        'cnb_cloud_gateway_verify',
        '从本机真打一次云网关，确认端口预览、key、上游模型三者都通。',
        { properties: { url: { type: 'string' }, key: { type: 'string' }, model: { type: 'string' } } },
        (input) => operations['cloud.verify'](input),
      )
      register(
        'cnb_cloud_gateway_wire',
        '把已采集到的云网关写成 dsh 的 llm-pi-ai provider（可手工跳过建仓库那一步）。',
        {
          properties: {
            repo: { type: 'string' },
            baseURL: { type: 'string', description: '形如 https://xxx-8794.cnb.run/v1' },
            key: { type: 'string' },
            models: { type: 'array', items: { type: 'string' } },
            route: { type: 'string' },
            makeDefault: { type: 'boolean' },
          },
          required: ['repo', 'baseURL', 'key'],
        },
        (input) => operations['cloud.wire'](input),
      )
      register(
        'cnb_keepalive_status',
        '列出所有运行中的云环境并给出保活体检：已运行多久、距 18 小时上限还剩多久、'
          + '下一次凌晨 4–6 点强制回收在几点、哪个是云网关的承载环境。'
          + '传 probe: true 会真打一次每个环境的端口预览域名，验证心跳目标可达。',
        { properties: { probe: { type: 'boolean' }, port: { type: 'integer' }, repo: { type: 'string' } } },
        (input) => keepaliveStatus(input ?? {}),
      )
      register(
        'cnb_keepalive_setup',
        '生成外部心跳配置（独立 Runner 上的 crontab），用于防止云环境因 10 分钟空闲被回收。'
          + '默认只返回可并入 .cnb.yml 的片段；传 apply: true 才由插件直接写入。'
          + '注意：它挡不住 18 小时上限与凌晨 4–6 点的不过夜策略。',
        {
          properties: {
            repo: { type: 'string' },
            port: { type: 'integer' },
            intervalMinutes: { type: 'integer' },
            image: { type: 'string' },
            apply: { type: 'boolean' },
          },
        },
        (input) => keepaliveSetup(input ?? {}),
      )
      register(
        'cnb_keepalive_ping',
        '从本机向某个环境的端口预览域名发一个请求：验证地址可达，并补上当前这一轮活跃。'
          + '持续保活仍需外部定时任务（cnb_keepalive_setup 生成）。',
        { properties: { repo: { type: 'string' }, sn: { type: 'string' }, port: { type: 'integer' } }, required: ['repo'] },
        (input) => keepalivePing(input),
      )
      register(
        'cnb_keepalive_automate',
        '全自动守护：生成一个跑在独立 Runner 上的 crontab，负责「心跳 + 滚动重建」。'
          + '运行中且剩余 >2h 只发心跳；剩余 ≤2h 或已被回收时，云网关承载环境自动重建；'
          + '普通环境只报告（重启正在用的开发环境会丢未提交的工作）。'
          + '默认只返回片段与当前处置计划，传 apply:true 才写入 .cnb.yml。',
        {
          properties: {
            repo: { type: 'string' },
            gatewayRepo: { type: 'string' },
            intervalMinutes: { type: 'integer' },
            gatewayPort: { type: 'integer' },
            servicePort: { type: 'integer' },
            image: { type: 'string' },
            apply: { type: 'boolean' },
            renewPolicy: { type: 'string', enum: ['keep', 'renew'], description: 'keep（默认）：只保活，撑满 18 小时不新建环境，省额度；renew：到点前滚动重建，需连续可用时用' },
          },
        },
        (input) => keepaliveAutomate(input ?? {}),
      )
  })

  // Keep the exported surface discoverable for tests and for future hosts.
  return {
    operations,
    runOperation,
    status,
    beginLogin,
    pollLogin,
    listRepositories,
    deleteRepositories,
    cleanupStatus,
    cleanupCycle,
    cleanupSetup,
    environmentCleanup,
    buildCleanupCrontab,
    loadAllRepositories,
    cleanupProtection,
    usage,
    gatewayProbe,
    configureGateway,
    provisionGateway,
    keepaliveStatus,
    keepaliveSetup,
    keepalivePing,
    keepaliveAutomate,
    immortalCycle,
    selfHealGateway,
    autopilot,
    planQuota,
    __testMergeTop: (a,b)=>mergeTopLevelEvents(a,b),
    __testMergeCrontab: (a, b) => mergeCrontab(a, b),
    harvestGatewayFromLogs,
    verifyCloudGateway,
    wireCloudProvider,
    cloudGatewayState,
    diagnoseToken,
    listAccounts,
    switchAccount,
    renameAccount,
    removeAccount,
    requestId: randomUUID(),
    // Test seams: drive one sign-in step without a phone or a real CNB session.
    __test: {
      /** Replace the live attempt with a stub that answers the session protocol. */
      setAttempt(stub) {
        attempt = stub
      },
      /** Observe the stored record without going through the panel. */
      readStored: () => readRecord(),
      /** Observe the vault index, including the ids no panel view exposes. */
      readIndex: () => readIndex(),
      /**
       * Write one account the way a sign-in would, so "add" and "switch to it" can be
       * asserted as two different outcomes without a phone.
       */
      writeRecord: (payload, options) => writeRecord(payload, options ?? {}),
      /** Run the duplicate cleanup directly; the panel calls the same operation. */
      dedupe: () => dedupeAccounts(),
      /**
       * Store a session-only record the way the tail of `pollLogin` does, so the
       * "nothing without a session" rule is testable in isolation.
       */
      storeSessionOnly: (payload) => (typeof payload?.session === 'string' && payload.session !== ''
        ? writeRecord({ ...payload, scopeProfile: 'session-only' })
        : { id: null, created: false, replaced: null, keptActive: null }),
    },
  }
}

export default { name, apply }
