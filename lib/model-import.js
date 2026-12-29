/**
 * 模型导入共享层（模板市场「模型接入」与本地直连共用）。
 *
 * 核心约束：**复用**既有模型导入链路，而不是另起一套。
 * 导入结果最终都落到 `wireCloudProvider()` -> `importModels()` -> `describeModel()` /
 * `cloudProviderProfile()`，所以这里只负责：
 *
 *   1. 提供统一的模型清单（含每个模型可配置的 `tier` 档位与 `vision` 图片开关）；
 *   2. 把用户设置持久化到 credentials（`DSH_CNB_MODEL_IMPORT`）+ 文件兜底
 *      `$DSH_HOME/dsh-cnb/model-import.json`（沿用 cleanup 设置的三层落点）；
 *   3. 把用户设置展开成 `wireCloudProvider()` 认识的画像：
 *      - `vision: true`  -> `input: ['text', 'image']`
 *      - `vision: false` -> `input: ['text']`
 *      - `tier` 只做展示/配置元数据，不写进 pi-ai（pi-ai schema 不认该字段）
 *      其余 contextWindow / maxTokens / efforts 全部走 `describeModel()`，
 *      确保导入后模型能力和模板市场里导入的一模一样。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DEFAULT_MODEL_ID, MODEL_CHOICES, canonicalModelId, describeModel, highestEffort, isImportableModel } from './model-catalog.js'

/** 可选的档位名（UI 下拉框用）。 */
export const MODEL_TIERS = [
  { id: 'fast', label: '快速', note: '低成本、低延迟' },
  { id: 'standard', label: '标准', note: '均衡' },
  { id: 'pro', label: '旗舰', note: '更强推理/能力' },
  { id: 'custom', label: '自定义', note: '手动指定档位' },
]

const VALID_TIERS = new Set(MODEL_TIERS.map((tier) => tier.id))
/** 凭证库里保存模型导入设置的普通值引用名（不是密钥）。 */
export const MODEL_IMPORT_SETTING_REF = 'DSH_CNB_MODEL_IMPORT'

const DEFAULTS = {
  selected: [DEFAULT_MODEL_ID],
  route: null,
  makeDefault: true,
}

/** 可导入模型（与 MODEL_CHOICES 保持同一份清单）。 */
export function importModelCatalog() {
  return MODEL_CHOICES.map((entry) => {
    const profile = describeModel(entry.id)
    return {
      id: entry.id,
      label: entry.label ?? entry.id,
      name: profile.name ?? entry.label ?? entry.id,
      brand: entry.brand ?? null,
      note: entry.note ?? null,
      rate: entry.rate ?? null,
      promoRate: entry.promoRate ?? null,
      tier: VALID_TIERS.has(entry.tier) ? entry.tier : 'standard',
      tierLabel: MODEL_TIERS.find((tier) => tier.id === (VALID_TIERS.has(entry.tier) ? entry.tier : 'standard'))?.label ?? '标准',
      vision: entry.vision !== false,
      contextWindow: profile.contextWindow,
      maxTokens: profile.maxTokens,
      efforts: profile.efforts,
      defaultEffort: highestEffort(entry.id),
    }
  })
}

function normalizeTier(tier, fallback) {
  if (typeof tier === 'string' && VALID_TIERS.has(tier.trim())) return tier.trim()
  return fallback
}

/**
 * 归一化持久化设置。
 * 形状：`{ selected: string[], route: string|null, makeDefault: boolean,
 *          tiers: Record<modelId, string>, vision: Record<modelId, boolean> }`
 */
export function normalizeModelImportSettings(raw, options = {}) {
  const source = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const catalog = importModelCatalog()
  const ids = new Set(catalog.map((item) => item.id))
  const fallbackSelected = Array.isArray(options.fallback?.selected) ? options.fallback.selected : DEFAULTS.selected
  const rawSelected = Array.isArray(source.selected) ? source.selected : fallbackSelected
  const selected = []
  for (const id of rawSelected) {
    const key = typeof id === 'string' ? canonicalModelId(id.trim()) : ''
    if (key === '' || !ids.has(key) || selected.includes(key) || !isImportableModel(key)) continue
    selected.push(key)
  }
  if (selected.length === 0) {
    for (const id of DEFAULTS.selected) if (ids.has(id) && !selected.includes(id)) selected.push(id)
  }

  const sourceTiers = source.tiers !== null && typeof source.tiers === 'object' && !Array.isArray(source.tiers) ? source.tiers : {}
  const sourceVision = source.vision !== null && typeof source.vision === 'object' && !Array.isArray(source.vision) ? source.vision : {}
  const fallbackTiers = options.fallback?.tiers ?? {}
  const fallbackVision = options.fallback?.vision ?? {}
  const tiers = {}
  const vision = {}
  for (const item of catalog) {
    const fallbackTier = normalizeTier(fallbackTiers[item.id], item.tier)
    tiers[item.id] = normalizeTier(sourceTiers[item.id], fallbackTier)
    const fallbackVisionValue = typeof fallbackVision[item.id] === 'boolean' ? fallbackVision[item.id] : item.vision
    vision[item.id] = typeof sourceVision[item.id] === 'boolean' ? sourceVision[item.id] : fallbackVisionValue
  }

  let route = null
  const rawRoute = source.route !== undefined ? source.route : options.fallback?.route
  if (typeof rawRoute === 'string' && rawRoute.trim() !== '') route = rawRoute.trim()
  const rawMakeDefault = source.makeDefault !== undefined ? source.makeDefault : options.fallback?.makeDefault
  const makeDefault = typeof rawMakeDefault === 'boolean' ? rawMakeDefault : DEFAULTS.makeDefault

  return { selected, route, makeDefault, tiers, vision }
}

/**
 * 把设置里选中的模型展开成 `wireCloudProvider()` 需要的模型对象。
 * 注意：tier 不进画像；vision 映射到 pi-ai 唯一认可的 `input` 字段。
 */
export function buildImportedModels(settings) {
  const normalized = normalizeModelImportSettings(settings)
  return normalized.selected.map((id) => {
    return buildImportedModelProfile(id, normalized)
  })
}

/**
 * 单个模型 id + 设置 -> `wireCloudProvider()` 接受的模型画像对象。
 * 能力字段全部来自 describeModel，仅 `input` 按 vision 开关覆盖。
 */
export function buildImportedModelProfile(id, settings) {
  const normalized = normalizeModelImportSettings(settings)
  const profile = describeModel(id)
  const vision = normalized.vision[id] !== false
  // 名称保持与 describeModel 一致（name=id），确保「导入后的模型效果与既有模型导入一致」。
  return {
    id,
    name: profile.name ?? id,
    contextWindow: profile.contextWindow,
    maxTokens: profile.maxTokens,
    efforts: profile.efforts,
    input: vision ? ['text', 'image'] : ['text'],
    tier: normalized.tiers[id] ?? null,
    vision,
  }
}

/**
 * 按给定 id 列表（例如云端探测返回的模型）构造画像，应用已保存的 vision/tier 设置。
 */
export function buildImportedModelProfiles(ids, settings) {
  const normalized = normalizeModelImportSettings(settings)
  const list = Array.isArray(ids) ? ids : []
  const out = []
  const seen = new Set()
  for (const raw of list) {
    const id = typeof raw === 'string' ? raw.trim() : ''
    if (id === '' || !isImportableModel(id) || seen.has(id)) continue
    seen.add(id)
    out.push(buildImportedModelProfile(id, normalized))
  }
  return out
}

/** 面板/工具返回的完整视图：模型清单 + 当前设置 + 可用档位。 */
export function modelImportState(settings) {
  const normalized = normalizeModelImportSettings(settings)
  const catalog = importModelCatalog().map((item) => ({
    ...item,
    tier: normalized.tiers[item.id] ?? item.tier,
    vision: normalized.vision[item.id] !== false,
    selected: normalized.selected.includes(item.id),
  }))
  return {
    catalog,
    tiers: MODEL_TIERS,
    selected: normalized.selected,
    route: normalized.route,
    makeDefault: normalized.makeDefault,
    count: catalog.length,
  }
}

function defaultHome() {
  const explicit = typeof process.env.DSH_HOME === 'string' && process.env.DSH_HOME.trim() !== '' ? process.env.DSH_HOME.trim() : ''
  return explicit !== '' ? explicit : join(process.env.HOME ?? '/root', '.dsh')
}

export function modelImportFile(home) {
  const base = typeof home === 'string' && home.trim() !== '' ? home.trim() : defaultHome()
  return join(base, 'dsh-cnb', 'model-import.json')
}

/**
 * 读取设置。三层落点：credentials -> 文件 -> 默认。
 * @param {{ credentials?: any, home?: string }} [options]
 */
export async function readModelImportSettings(options = {}) {
  const credentials = options.credentials
  if (credentials !== undefined && typeof credentials.resolve === 'function') {
    try {
      const found = await credentials.resolve(MODEL_IMPORT_SETTING_REF)
      if (found?.value !== undefined && found.value !== null && found.value !== '') {
        const parsed = typeof found.value === 'string' ? JSON.parse(found.value) : found.value
        if (parsed !== null && typeof parsed === 'object') {
          return { settings: normalizeModelImportSettings(parsed), source: 'credentials' }
        }
      }
    } catch {
      // 凭证库读失败不是错误：下面还有文件与默认值两层。
    }
  }
  const file = modelImportFile(options.home)
  if (existsSync(file)) {
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8'))
      if (parsed !== null && typeof parsed === 'object') {
        return { settings: normalizeModelImportSettings(parsed), source: 'file', file }
      }
    } catch {
      // 坏文件当默认设置；不要让一行 JSON 把整块功能锁死。
    }
  }
  return { settings: normalizeModelImportSettings({}), source: 'default', file }
}

/**
 * 写入设置（部分更新会与当前设置合并）。
 * 返回 `{ settings, storedIn, tried }`，与 cleanup 的写入契约保持一致。
 * @param {{ credentials?: any, home?: string }} options
 * @param {Record<string, unknown>} patch
 */
export async function writeModelImportSettings(options, patch) {
  const current = await readModelImportSettings(options)
  const merged = {
    ...current.settings,
    ...(patch !== null && typeof patch === 'object' && !Array.isArray(patch) ? patch : {}),
    tiers: {
      ...current.settings.tiers,
      ...(patch?.tiers !== null && typeof patch?.tiers === 'object' && !Array.isArray(patch.tiers) ? patch.tiers : {}),
    },
    vision: {
      ...current.settings.vision,
      ...(patch?.vision !== null && typeof patch?.vision === 'object' && !Array.isArray(patch.vision) ? patch.vision : {}),
    },
  }
  const settings = normalizeModelImportSettings(merged, { fallback: current.settings })
  const payload = JSON.stringify(settings)
  const tried = []
  const credentials = options.credentials
  if (credentials !== undefined && typeof credentials.set === 'function') {
    try {
      await credentials.set(MODEL_IMPORT_SETTING_REF, payload)
      return { settings, storedIn: 'credentials', previous: current.settings, tried }
    } catch (error) {
      tried.push({ where: 'credentials', error: error instanceof Error ? error.message : String(error) })
    }
  }
  const file = modelImportFile(options.home)
  try {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, `${JSON.stringify(settings, null, 2)}\n`, 'utf8')
    return { settings, storedIn: 'file', file, previous: current.settings, tried }
  } catch (error) {
    tried.push({ where: 'file', error: error instanceof Error ? error.message : String(error) })
  }
  return { settings, storedIn: 'memory', previous: current.settings, tried }
}
