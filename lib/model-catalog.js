/**
 * 模型发现：上游没有清单接口，只能用「真调用」当探针。
 *
 * CNB AI 网关不提供 `/models`（`/-/ai/models`、`/-/ai-ide/v2/models`、
 * `/-/model/list` 全部 404），而它自己的错误码恰好是一枚判定位：
 *
 *   `[MODEL_NOT_IN_LIST]`              → 这个 id 不在网关目录里（猜错了）
 *   `[MODEL_NOT_AVAILABLE_FOR_ORG]`    → 在目录里，但当前组织没开通
 *   `200`                              → 可用
 *
 * 所以「发现模型」= 拿一批候选 id 并发探一遍，按这三个结果分类。实测 16 个并发
 * 探测约 2.9 秒，代价可以接受，而且只在网关启动时做一次。
 *
 * 候选表只是**起点**，不是真相：用户可以在 `models` 里给任意 id，插件照探不误。
 * 上游以后加了新模型，只要 id 出现在候选表或用户输入里就能被发现，不需要发版。
 */

// 已下架的旧活动 id（hy4flash）不再作为可导入模型；其余候选由上游探测筛选。
export function isImportableModel(id) {
  return typeof id === 'string' && id.trim() !== '' && id.trim().toLowerCase() !== 'hy4flash'
}

/** 一次探测的判定。 */
export const VERDICTS = {
  ok: 'ok',
  unknown: 'unknown',
  notEntitled: 'not-entitled',
  error: 'error',
}

/**
 * 对单个模型 id 做一次最小调用，返回判定。
 *
 * `max_tokens` 给 8 而不是 1：`hy4`、`step-5-preview` 这类推理模型会先吐
 * `reasoning_content`，预算太小会让 `content` 为空 —— 探测只看 HTTP 状态，
 * 所以不影响判定，但把预算压在 8 以内有过一次「探测通过、真实调用空回复」的
 * 误判，值得留一点余量。
 *
 * @param {{ token: string, repo: string, id: string, flavour?: 'v2' | 'v1', timeoutMs?: number, fetchImpl?: typeof fetch }} input
 * @returns {Promise<{ id: string, verdict: string, status: number, detail?: string }>}
 */
export async function probeModel(input) {
  const flavour = input.flavour ?? 'v2'
  const path = flavour === 'v1' ? '/-/ai/chat/completions' : '/-/ai-ide/v2/chat/completions'
  const url = `https://api.cnb.cool/${input.repo}${path}`
  const doFetch = input.fetchImpl ?? fetch
  try {
    const response = await doFetch(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${input.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: input.id,
        stream: true,
        // 最小的合法请求：只为一枚错误码，不需要真答案。
        messages: [{ role: 'user', content: 'hi' }],
        max_tokens: 8,
      }),
      signal: AbortSignal.timeout(input.timeoutMs ?? 20_000),
    })
    if (response.ok) {
      // 读完 body 才能释放连接；内容不重要。
      await response.text().catch(() => '')
      return { id: input.id, verdict: VERDICTS.ok, status: response.status }
    }
    const text = await response.text().catch(() => '')
    const verdict = /MODEL_NOT_IN_LIST/.test(text)
      ? VERDICTS.unknown
      : /MODEL_NOT_AVAILABLE_FOR_ORG/.test(text)
        ? VERDICTS.notEntitled
        : VERDICTS.error
    return { id: input.id, verdict, status: response.status, detail: text.slice(0, 200) }
  } catch (error) {
    return { id: input.id, verdict: VERDICTS.error, status: 0, detail: String(error?.message ?? error) }
  }
}

/**
 * 并发探测一批模型，分类输出。
 *
 * ## 并发度怎么定的（2026-12-13 实测，160 个 id）
 *
 * 探针分两类，代价差两个数量级：
 *   · 不存在的 id（宽探测里占九成以上）—— 上游秒回 `MODEL_NOT_IN_LIST`；
 *   · 可用的 id —— 真要跑一次流式生成，受模型自身速度限制（0.5–5s）。
 *
 * 所以总耗时几乎完全由「可用模型那几十条」决定，而它们的并发上限就是并发度。
 * 实测同一批 160 个 id：
 *
 *   并发 12 → 3209ms      并发 24 → 1680ms
 *   并发 16 → 1755ms      并发 32 → 2207ms（反而变慢）
 *
 * 24 是拐点：再多就开始和上游的连接数限制/带宽抢资源，尾部延迟反而拉长。
 * 所以默认取 24、上限放到 32。相比原来的「默认 8 / 封顶 16」，网关启动时
 * 发现模型这一段快了约 45%，而结果完全一致（都是 11 可用 / 1 未开通）。
 *
 * @param {{ token: string, repo: string, ids: string[], concurrency?: number, flavour?: 'v2' | 'v1', fetchImpl?: typeof fetch }} input
 * @returns {Promise<{ available: string[], notEntitled: string[], unknown: string[], failed: Array<{ id: string, detail?: string }>, probed: number }>}
 */
export async function discoverModels(input) {
  const ids = [...new Set(input.ids.map((id) => String(id).trim()).filter(Boolean))]
  const concurrency = Math.max(1, Math.min(32, input.concurrency ?? 24))
  const available = []
  const notEntitled = []
  const unknown = []
  const failed = []
  let cursor = 0
  const workers = Array.from({ length: Math.min(concurrency, ids.length) }, async () => {
    while (cursor < ids.length) {
      const index = cursor
      cursor += 1
      const id = ids[index]
      const result = await probeModel({
        token: input.token,
        repo: input.repo,
        id,
        flavour: input.flavour,
        // 透传注入的 fetch：测试要能不碰网络地驱动这套分类，云端也可以换成
        // 带重试或带计时的实现。
        ...(input.fetchImpl === undefined ? {} : { fetchImpl: input.fetchImpl }),
      })
      if (result.verdict === VERDICTS.ok) available.push(id)
      else if (result.verdict === VERDICTS.unknown) unknown.push(id)
      else if (result.verdict === VERDICTS.notEntitled) notEntitled.push(id)
      else failed.push({ id, detail: result.detail })
    }
  })
  await Promise.all(workers)
  // 保持输入顺序：面板上的模型列表不该因为并发完成顺序而跳动。
  const order = new Map(ids.map((id, index) => [id, index]))
  const sort = (list) => [...list].sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0))
  return {
    available: sort(available),
    notEntitled: sort(notEntitled),
    unknown: sort(unknown),
    failed,
    probed: ids.length,
  }
}

/**
 * 宽探测的 id 命名池：按家族拼出「可能存在」的 id，让上游自己回答存不存在。
 *
 * ## 为什么需要它
 *
 * 候选表是**静态**的，而上游是**动的**：它加了模型，静态表不会自己长出来。
 * 更糟的是这个失败是沉默的 —— 网关照常工作，只是少几个选项，没人会去数。
 * 实测（2026-11）就撞上过：云端只报 4 个模型，而实际可用 9 个。
 *
 * 既然一次全量探测只要约 3 秒（并发 8），就没有理由只探静态表。
 *
 * ## 代价可控
 *
 * 池子按家族 + 版本号组合，规模在百级；`MODEL_NOT_IN_LIST` 是纯查询、秒回，
 * 真正慢的是可用模型的流式响应，那部分用 `max_tokens: 8` 压住。默认关闭
 * （`DSH_GW_DISCOVER_WIDE=1` 开启），因为多数部署不需要每次启动都探一遍。
 */
export function wideProbeIds(seeds = []) {
  const families = [
    'deepseek-v4', 'deepseek-v4.1', 'deepseek-v4.2',
    'glm-5.3', 'glm-5.4', 'glm-5',
    'step-5', 'step-6',
    'mimo-v2.6', 'mimo-v2',
    'minimax-m3.1', 'minimax-m3', 'minimax-m4',
    'space-bunny', 'hy4', 'hy4.1', 'hy5',
  ]
  const suffixes = ['', '-flash', '-pro', '-air', '-turbo', '-preview', '-max', '-flashx', 'std', 'free']
  const ids = new Set(seeds.filter(isImportableModel))
  for (const family of families) {
    ids.add(family)
    for (const suffix of suffixes) ids.add(`${family}${suffix}`)
  }
  return [...ids]
}

// CNB 模型选择面板的展示顺序和倍率。限免由上游结算，使用同一个调用 ID。
// 上下文及推理档位参考 DSH 内置 pi-ai 目录，CNB 实际限制取决于上游。
const models = [
  {
    id: 'hy4', label: 'Hy4', brand: 'tencenthy', tier: 'pro', rate: '0.29x',
    contextWindow: 1_048_576, maxTokens: 64_000, efforts: ['high'],
  },
  {
    id: 'hy4.1-flash', label: 'Hy4.1 flash', brand: 'tencenthy', tier: 'fast', rate: '0.03x',
    promoRate: '0.00x', note: '限免期间 0.00x，实际倍率以 CNB 结算为准',
    contextWindow: 1_048_576, maxTokens: 64_000, efforts: ['high'],
  },
  {
    id: 'step-5', label: 'Step-5', brand: 'stepfun', tier: 'standard', rate: '0.33x',
    contextWindow: 1_000_000, maxTokens: 64_000, efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
  },
  {
    id: 'deepseek-v4.1-flash', label: 'Deepseek-V4.1-Flash', brand: 'deepseek', tier: 'standard', rate: '0.11x',
    note: '错峰使用', contextWindow: 1_048_576, maxTokens: 128_000, efforts: ['off', 'low', 'high', 'max'],
  },
  {
    id: 'kimi-k3.2-flash', label: 'Kimi-K3.2-Flash', brand: 'moonshot', tier: 'fast', rate: '0.10x',
    contextWindow: 1_048_576, maxTokens: 131_072, efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
  },
  {
    id: 'minimax-m4', label: 'MiniMax-M4', brand: 'minimax', tier: 'standard', rate: '0.35x',
    contextWindow: 1_048_576, maxTokens: 128_000, efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
  },
  {
    id: 'glm-5.4', label: 'GLM-5.4', brand: 'zhipu', tier: 'pro', rate: '0.69x',
    contextWindow: 1_048_576, maxTokens: 131_072, efforts: ['low', 'high', 'max'],
  },
  {
    id: 'glm-5.3-flash', label: 'GLM-5.3-Flash', brand: 'zhipu', tier: 'fast', rate: '0.08x',
    contextWindow: 1_048_576, maxTokens: 131_072, efforts: ['low', 'high', 'max'],
  },
  {
    id: 'glm-5.3-flashx', label: 'GLM-5.3-FlashX', brand: 'zhipu', tier: 'standard', rate: '0.19x',
    contextWindow: 1_048_576, maxTokens: 131_072, efforts: ['low', 'high', 'max'],
  },
  {
    id: 'mimo-v2.6-pro', label: 'Xiaomi MiMo-V2.6-Pro', brand: 'xiaomi', tier: 'standard', rate: '0.13x',
    contextWindow: 1_048_576, maxTokens: 128_000, efforts: ['high'],
  },
  {
    id: 'qwen4-max', label: 'Qwen4-Max', brand: 'qwen', tier: 'pro', rate: '0.53x',
    contextWindow: 1_048_573, maxTokens: 131_072, efforts: ['low', 'high', 'xhigh'],
  },
]

export const MODEL_CHOICES = models.map(model => ({ vision: true, ...model }))
export const MODEL_CATALOG = Object.fromEntries(models.map(model => [model.id, model]))
export const DEFAULT_MODEL_ID = 'deepseek-v4.1-flash'
// 网关和模板按默认模型优先排序，接入面板沿用上面的展示顺序。
export const GATEWAY_MODEL_IDS = [
  DEFAULT_MODEL_ID,
  ...models.map(model => model.id).filter(id => id !== DEFAULT_MODEL_ID),
]

/**
 * 上游的**别名**表：请求左边的 id，响应里的 `model` 字段回右边的 id。
 *
 * ## 为什么不再把 `hy4std` 当独立模型对外提供
 *
 * 实测（2026-12-13，api.cnb.cool/-/ai-ide/v2，temperature=0，同一提示重复多轮）：
 *
 *   · 请求 `hy4std`，响应的 `model` 字段**永远是 `hy4`**，从未回 `hy4std`；
 *   · 两者的 `prompt_tokens` 逐题完全相同（同一分词器）；
 *   · 两者的输出差异与「同一模型连跑两次」的差异同量级 —— 同一提示下
 *     hy4 三次 completion_tokens 是 254 / 209 / 299，hy4std 是 49 / 276 / 171，
 *     波动区间重叠，说明那点差别来自采样随机性，不是两个模型。
 *
 * 结论：`hy4std` 是同一个模型在网关侧的第二个名字，把它列进模型选择器只会让
 * 用户以为多了一个可选档位，选它却得不到任何不同的能力。所以对外清单只留
 * `hy4`。
 *
 * ## 但别名要一直认
 *
 * 不少旧配置（以及别人写好的 provider 片段）里写的是 `hy4std`。直接删掉会让
 * 那些配置变成「模型不存在」。所以保留这层映射：遇到 `hy4std` 就按 `hy4`
 * 处理，既不报错，也不会在清单里冒出重复项。
 */
export const MODEL_ALIASES = { hy4std: 'hy4', 'hy4-flash': 'hy4.1-flash', 'hy4.1-flash-free': 'hy4.1-flash', 'hy4.1-flash-paid': 'hy4.1-flash' }

/**
 * 别名归一：把上游的别名换成 canonical id。
 *
 * 默认**不改写请求**——`hy4std` 这个名字上游照样接受，发它没有问题；
 * 这个函数是给「去重、比对路由是否一致、展示」用的。
 *
 * @param {string} id
 */
export function canonicalModelId(id) {
  return Object.hasOwn(MODEL_ALIASES, id) ? MODEL_ALIASES[id] : id
}

/**
 * 模型 id → 写进 provider 的元数据。
 *
 * 表里有就照表（那是实测过的档位）；没有就按家族给一个**保守**默认：
 * 上下文窗口宁可小（写大了请求会在中途被上游截断），推理档位宁可少
 * （给了不支持的档位等于制造一个必然失败的选项）。
 *
 * @param {string} id
 * @returns {{ id: string, name: string, contextWindow: number, maxTokens: number, efforts: string[] }}
 */
export function describeModel(id) {
  const key = canonicalModelId(id)
  if (Object.hasOwn(MODEL_CATALOG, key)) {
    const known = MODEL_CATALOG[key]
    return { id, name: id, contextWindow: known.contextWindow, maxTokens: known.maxTokens, efforts: [...known.efforts] }
  }
  const lower = String(id).toLowerCase()
  // 先推理后作答的家族：预算要留够，否则只剩 reasoning_content、答案为空。
  const drawsOut = lower.startsWith('hy4') || lower.startsWith('step') || lower.includes('space-bunny')
  return {
    id,
    name: id,
    contextWindow: lower.includes('deepseek') ? 256_000 : 128_000,
    maxTokens: drawsOut ? 32_768 : 8_192,
    // 未知模型的档位只留一个最通用的，不编造它支持哪些强度。
    efforts: ['high'],
  }
}

/**
 * 可选档位的展示顺序：dsh 的选择器按这个顺序排。
 */
export const EFFORT_ORDER = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']

/**
 * 把 `efforts` 数组排成稳定顺序。
 * @param {string[]} efforts
 */
export function orderEfforts(efforts) {
  return [...new Set(efforts)].sort((a, b) => {
    const ia = EFFORT_ORDER.indexOf(a)
    const ib = EFFORT_ORDER.indexOf(b)
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib)
  })
}

// DSH 在 provider 层设置默认档位，模型层负责把 Max 转成各自的上游参数。
export function highestEffort(id) {
  return MODEL_CATALOG[canonicalModelId(id)]?.efforts?.at(-1)
}

export function reasoningEffortMap(id, efforts) {
  const map = Object.fromEntries(efforts.map(level => [level, level === 'off' ? null : level]))
  if (highestEffort(id) && !map.max) {
    const highest = orderEfforts(efforts).at(-1)
    if (highest && highest !== 'off') map.max = highest
  }
  return map
}

export function defaultReasoning(ids) {
  return ids.length && ids.every(id => highestEffort(id)) ? { reasoning: 'max' } : {}
}

/**
 * 合并「用户点名要的」与「探测发现的」，给出最终对外清单。
 *
 * 用户点名但探测失败的照旧**排除** —— 一条永远 403 的模型写进 provider 只会让
 * dsh 的选择器里出现一个必然失败的选项。排除了什么、为什么，由调用方报出来。
 *
 * @param {{ requested?: string[], discovered: string[], fallback?: string[] }} input
 */
export function resolveModelCatalog(input) {
  const requested = (input.requested ?? []).map((id) => String(id).trim()).filter(Boolean)
  const discovered = input.discovered ?? []
  const merged = []
  const seen = new Set()
  /**
   * 按 **canonical** id 去重，别名不占位置。
   *
   * 这一步不能省：宽探测按「家族 + 后缀」拼 id 去问上游，而 `hy4std` 正好是
   * `hy4` + `std` —— 它会自己把 `hy4std` 探回来，于是即使候选表里删掉了，
   * 最终清单里依旧会冒出这个别名（实测 2026-12-13：重启后 `/v1/models`
   * 又变回 11 个，末尾多一个 hy4std）。
   *
   * 用 canonical 做 key 之后：`hy4` 先出现就把位置占住，后来的 `hy4std`
   * 归一到 `hy4` 撞上 seen 被丢弃；反过来也一样。最终每个真实模型只出现一次。
   */
  for (const id of [...requested, ...discovered]) {
    if (!isImportableModel(id)) continue
    /**
     * 存 canonical id，而不是用户写的那串。
     *
     * 这样对外清单里永远是可读、可复用、能直接贴进 provider 的规范名：
     * 用户传 `hy4std` 得到的是 `hy4`，不会在清单里留一个「只有这个部署才认」
     * 的别名 —— 那种条目复制到别处就失效了。
     */
    const key = canonicalModelId(id)
    if (seen.has(key)) continue
    seen.add(key)
    merged.push(key)
  }
  if (merged.length === 0) return (input.fallback ?? []).filter(isImportableModel)
  return merged
}
