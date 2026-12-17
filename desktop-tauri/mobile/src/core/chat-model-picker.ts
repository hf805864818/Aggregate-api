/**
 * 对话模型选择器的候选清单纯逻辑（ChatView 的「选择对话模型」抽屉）。
 *
 * ── 数据源必须与桌面端「选择模型」下拉同口径（`ui-shared/assistant-models.ts` 的
 * `modelOptionsFrom`）────────────────────────────────────────────────────────
 *
 * 桌面下拉读的是 `GET /api/session` 的 `models`（= `catalog::session_models` =
 * `models_with_provider(store, None)`，与 `GET /v1/models` 同一份目录），再经
 * `modelOptionsFrom` 排除非对话模型。`/api/models/manage` 是**管理视图**，与它对
 * 不齐（旧版只读 manage 时，抽屉里能看到的模型比桌面少一截）：
 *   1. manage 每一行都可能是 `enabled: false`（「模型管理」页的开关），打开列表时
 *      后端已经把 `disabled` 的模型按家过滤掉一部分；而默认启用的**映射别名**
 *      （`mappings[].alias → target`，例如「Phanthy-fast」这类对外名）在 manage 里
 *      只以 `aliases: string[]` 挂在目标行上，旧版 `buildChatModelChoices` 不看
 *      `aliases`，于是整批别名变成「不存在」——用户看到的「模型显示不全」；
 *   2. manage 不含**路由分组**（`routing_groups::append_public` 的 `routing-group`
 *      条目只在对外视图里出现），分组模型在旧版抽屉里同样缺席；
 *   3. 能力位（生图 / 嵌入 / 重排 / 决策）在 manage 里是 `supports_*` 布尔位，
 *      而在对外视图里是 `kind` + `supports_*`（`models::list_item` 只保留显式
 *      `kind`），旧版按 `supports_*` 过滤会误杀带生图能力的对话模型 —— 与桌面
 *      `modelOptionsFrom`（只认 `kind` 与 `supports_image_generation` 等**对外字段**）
 *      不是同一口径。
 *
 * 策略：`/api/session` 的 `models` 拿得到时，以它为唯一候选来源（与桌面逐条同口径，
 * 只做「同 id 大小写不敏感去重、取第一条」—— 桌面 `modelOptionsFrom` 的 `seen` 逻辑，
 * 但多带一份 `provider` 用于抽屉按家分组）；拿不到（旧后端 / 接口失败）才回退到
 * `/api/models/manage` + `/api/custom-providers` 两路合并。
 *
 * 不依赖 React / DOM / fetch，便于 `node --test` 直接覆盖。
 */
import type { CustomProviderSummary, ManageModel, ManageView, SessionPayload } from './api'

export type ChatModelChoice = {
  /** 对外模型名（提交给 /api/assistant/chat 的 model）。 */
  id: string
  /** 模型展示名（仅 `name` 与 `id` 不同时才带，见 `buildChatModelChoicesFromSession`）。 */
  name?: string
  provider: string
  /** 提供商展示名兜底；空串表示交给 providerDisplayName(provider) 查表。 */
  providerLabel: string
  /** 是否对外路由分组条目（`/api/session` 的 `routing_group: true`）。 */
  routingGroup?: boolean
}

type ModelLike = {
  id?: string
  name?: string
  provider?: string
  providerLabel?: string
  enabled?: boolean
  aliases?: unknown
  kind?: string
  protocol?: string
  supports_image_generation?: boolean
  supports_image_editing?: boolean
  supports_embeddings?: boolean
  supports_rerank?: boolean
  supports_decisions?: boolean
}

type SessionModelLike = {
  id?: string
  name?: string
  provider?: string
  providerLabel?: string
  owned_by?: string
  kind?: string
  supports_image_generation?: boolean
  supports_embeddings?: boolean
  supports_rerank?: boolean
  supports_decisions?: boolean
  routing_group?: boolean
}

const NON_CHAT_KINDS = new Set(['image', 'embedding', 'rerank', 'decision'])
const NON_CHAT_PROTOCOLS = new Set(['images', 'embeddings', 'rerank', 'decisions', 'systemone'])

/**
 * 桌面口径的对话判定：与 `ui-shared/assistant-models.ts` 的 `modelOptionsFrom` 逐条对应。
 * 只看对外字段（`kind` / `supports_image_generation` / `supports_embeddings` /
 * `supports_rerank` / `supports_decisions`）—— 不看 `supports_image_editing`（桌面对
 * 它没有排除项，且 `/v1/models` 的对话条目里它恒为 false），也不看 `protocol`。
 */
export function isDesktopChatModel(model: ModelLike | SessionModelLike | null | undefined): boolean {
  if (!model || typeof model !== 'object') return false
  const kind = typeof model.kind === 'string' ? model.kind.trim().toLowerCase() : ''
  if (NON_CHAT_KINDS.has(kind)) return false
  const row = model as ModelLike
  if (row.supports_image_generation === true) return false
  if (row.supports_embeddings === true) return false
  if (row.supports_rerank === true) return false
  if (row.supports_decisions === true) return false
  return true
}

/**
 * 管理视图行 / 自定义模型行的兼容判定（仅回退路径用）。
 * 比 `isDesktopChatModel` 多两个保守条件：显式的非对话 `protocol`、以及
 * `supports_image_editing`（manage 的 `supports_image_editing` 只在
 * `provider_model_supports_editing` 为真时才是 true，与对外视图同义）。
 */
export function isChatCapableModel(model: ModelLike | null | undefined): boolean {
  if (!model || typeof model !== 'object') return false
  if (typeof model.kind === 'string' && NON_CHAT_KINDS.has(model.kind)) return false
  if (typeof model.protocol === 'string' && NON_CHAT_PROTOCOLS.has(model.protocol.trim().toLowerCase())) return false
  if (model.supports_image_editing === true) return false
  return isDesktopChatModel(model)
}

/**
 * 自定义提供商的模型记录 → 对话候选行（与桌面 effectiveModelProtocol 同口径：
 * 显式协议 > 提供商默认协议；按模型 ID 推导的 embedding / rerank / decisions 只在
 * 非专用协议下生效）。生图 / 向量 / 重排 / 决策协议的行在这里就标成非对话。
 */
function customChatRows(
  providers: readonly CustomProviderSummary[],
): ModelLike[] {
  const out: ModelLike[] = []
  for (const provider of providers) {
    if (!provider || typeof provider !== 'object') continue
    const id = String(provider.id || '').trim()
    if (!id) continue
    const providerProtocol = String(provider.protocol || '').trim().toLowerCase() || 'chat_completions'
    const dedicated = providerProtocol === 'images' || providerProtocol === 'embeddings'
      || providerProtocol === 'rerank' || providerProtocol === 'decisions' || providerProtocol === 'systemone'
    const models = Array.isArray(provider.models) ? provider.models : []
    const mappings = Array.isArray(provider.mappings) ? provider.mappings : []
    for (const row of models) {
      const modelId = String(row?.id || '').trim()
      if (!modelId) continue
      const explicit = String(row?.protocol || '').trim().toLowerCase()
      const bare = (modelId.split('/').pop() || modelId).toLowerCase()
      let kind: string | undefined
      if (explicit && NON_CHAT_PROTOCOLS.has(explicit)) kind = NON_CHAT_KINDS.has(explicit) ? explicit : 'decision'
      else if (row?.kind && NON_CHAT_KINDS.has(row.kind)) kind = row.kind
      else if (!explicit && !dedicated) {
        if (bare.includes('rerank') || bare.includes('re-rank')) kind = 'rerank'
        else if (bare.includes('embedding') || bare.split(/[-_.:]/).some(part => part === 'embed') || bare.startsWith('bge-')) kind = 'embedding'
      }
      out.push({
        id: modelId,
        name: modelId,
        provider: id,
        providerLabel: String(provider.name || provider.label || id),
        enabled: row?.enabled !== false,
        kind,
        protocol: explicit || providerProtocol,
      })
    }
    // 别名映射（alias → target，不含同名默认绑定）：对外名也可直接选中，与其它提供商
    // 的「一条模型行一个对外名」同形。与 `custom_providers::public_models` 同口径：
    // 别名开关开、目标模型「存在且 enabled !== false（缺省 = 启用）」、别名 ≠ 目标名；
    // 朝生图 / 向量 / 重排 / 决策协议的别名不进对话选择器。
    const seenAliases = new Set<string>()
    for (const mapping of mappings) {
      const alias = String(mapping?.alias || '').trim()
      const target = String(mapping?.target || '').trim()
      if (!alias || !target || alias.toLowerCase() === target.toLowerCase()) continue
      if (mapping?.enabled === false) continue
      if (seenAliases.has(alias.toLowerCase())) continue
      const targetRow = models.find(item => String(item?.id || '').trim().toLowerCase() === target.toLowerCase())
      if (!targetRow) continue
      const targetDisabled = targetRow.enabled === false
      const targetExplicit = String(targetRow.protocol || '').trim().toLowerCase()
      const targetKind = targetRow.kind && NON_CHAT_KINDS.has(targetRow.kind) ? targetRow.kind : undefined
      if ((targetExplicit && NON_CHAT_PROTOCOLS.has(targetExplicit)) || targetKind) continue
      seenAliases.add(alias.toLowerCase())
      out.push({
        id: alias,
        name: alias,
        provider: id,
        providerLabel: String(provider.name || provider.label || id),
        // 目标原生 id 被禁用时，别名的默认绑定随之不可用（`resolve()` 要求目标 enabled）；
        // 此时别名带 `enabled: false`，由调用方（`legacyChoices`）整条剔除。
        enabled: !targetDisabled,
        protocol: providerProtocol,
      })
    }
  }
  return out
}

/**
 * 首选的对话候选清单：直接吃 `/api/session` 的 `models`（与桌面端下拉同一份
 * `catalog::session_models`）。
 *
 * 口径 = 桌面 `modelOptionsFrom`：非对话模型按 `kind` / `supports_*` 排除；
 * 对外 id（含别名、路由分组）保持目录顺序；同 id 大小写不敏感只取第一条（与
 * `modelOptionsFrom` 的 `seen` 同义）；每条带上 `provider` 供抽屉按家分组。
 * `provider` 缺失（旧后端）时由 `owned_by` 兜底；两者都没有的行不展示。
 */
export function buildChatModelChoicesFromSession(
  sessionModels: readonly (SessionModelLike | null | undefined)[] | null | undefined,
): ChatModelChoice[] {
  // 与桌面 `modelOptionsFrom` 同一道门：只吃数组（空数组 → 空清单）；拿不到数组
  // （旧后端没带 `models` 字段 / 改成对象形态）时调用方应改走回退路径，见
  // `buildChatModelChoices` 与 `sessionModelsOf`。
  const rows = (Array.isArray(sessionModels) ? sessionModels : []).filter(Boolean) as SessionModelLike[]
  const seen = new Set<string>()
  const out: ChatModelChoice[] = []
  for (const row of rows) {
    if (!isDesktopChatModel(row)) continue
    const id = String(row.id ?? '').trim()
    if (!id) continue
    const key = id.toLowerCase()
    if (seen.has(key)) continue
    const provider = String(row.provider || row.owned_by || '').trim()
    if (!provider) continue
    seen.add(key)
    const name = String(row.name ?? '').trim()
    const choice: ChatModelChoice = {
      id,
      provider,
      providerLabel: String(row.providerLabel || ''),
    }
    if (name && name.toLowerCase() !== id.toLowerCase()) choice.name = name
    if (row.routing_group === true) choice.routingGroup = true
    out.push(choice)
  }
  return out
}

function legacyChoices(
  manageModels: readonly (ManageModel | null | undefined)[] | null | undefined,
  customProviders: readonly (CustomProviderSummary | null | undefined)[] | null | undefined,
): ChatModelChoice[] {
  const rows: ModelLike[] = [
    ...(Array.isArray(manageModels) ? manageModels : []).filter(Boolean) as ModelLike[],
    ...customChatRows(
      (Array.isArray(customProviders) ? customProviders : []).filter(Boolean) as CustomProviderSummary[],
    ),
  ]
  const seen = new Set<string>()
  const out: ChatModelChoice[] = []
  const push = (row: ModelLike, provider: string): void => {
    if (row.enabled === false) return
    if (!isChatCapableModel(row)) return
    const id = String(row.id || row.name || '').trim()
    if (!id || !provider) return
    const key = `${provider.toLowerCase()}\u0000${id.toLowerCase()}`
    if (seen.has(key)) return
    seen.add(key)
    out.push({ id, provider, providerLabel: String(row.providerLabel || '') })
  }
  for (const row of rows) {
    push(row, String(row.provider || '').trim())
  }
  // manage 行上挂着的映射别名（`aliases: string[]`，仅列与原 provider 归属、目标即该行 id
  // 的映射条目；已启用、已绑定的都在列）。对外视图里它们各是一条可请求的模型名，回退路径
  // 里同样要能选到 —— 清单顺序与 `/api/session` 一致地放在全部原生 id 之后。
  for (const row of Array.isArray(manageModels) ? manageModels : []) {
    if (!row || typeof row !== 'object') continue
    const provider = String(row.provider || '').trim()
    const id = String(row.id || row.name || '').trim()
    if (!provider || !id || row.enabled === false || !isChatCapableModel(row as ModelLike)) continue
    const aliases = Array.isArray((row as { aliases?: unknown }).aliases)
      ? ((row as { aliases?: unknown[] }).aliases as unknown[])
      : []
    for (const raw of aliases) {
      const alias = typeof raw === 'string' ? raw.trim() : ''
      // 服务端 `advertised_names` 对别名是大小写敏感的精确去重：与原生 id 仅大小写不同的
      // 别名（`kimi-k3` vs `Kimi-K3`）是同一条绑定，不重复列出。
      if (!alias || alias.toLowerCase() === id.toLowerCase()) continue
      push({ ...(row as ModelLike), id: alias, name: alias, enabled: true }, provider)
    }
  }
  return out
}

/**
 * 把对话候选清单拼出来。
 *   · `sessionModels` 是数组（含空数组）→ 与桌面同口径（`buildChatModelChoicesFromSession`），
 *     不再叠加 manage（避免把后端已过滤的条目又塞回去、或把别名重复一遍）。
 *   · 否则（旧后端没带 `models` 字段）→ 回退到 `/api/models/manage` 行 + 别名 +
 *     `/api/custom-providers`（含别名映射），每行要求 `enabled !== false` 并排除非对话模型。
 *
 * 顺序：`/api/session` 的目录顺序（内置 / 插件可用提供商的对外名 → 自定义提供商 →
 * 路由分组）；回退路径里是 manage 行原序（后端已把默认启用的排前）→ 其后追加自定义
 * 提供商（按创建顺序）的模型与别名。
 */
export function buildChatModelChoices(
  manageModels: readonly (ManageModel | null | undefined)[] | null | undefined,
  customProviders: readonly (CustomProviderSummary | null | undefined)[] | null | undefined,
  sessionModels?: readonly (SessionModelLike | null | undefined)[] | null | undefined,
): ChatModelChoice[] {
  if (Array.isArray(sessionModels)) {
    return buildChatModelChoicesFromSession(sessionModels)
  }
  return legacyChoices(manageModels, customProviders)
}

/** 为一个抽屉内按提供商分组的模型清单（组序 = 首次出现顺序，组内保持目录顺序）。 */
export function groupChatModelChoices(
  choices: readonly ChatModelChoice[],
  providerNameOf: (provider?: string, fallback?: string) => string,
): Array<{ key: string; provider: string; label: string; items: ChatModelChoice[] }> {
  const groups: Array<{ key: string; provider: string; label: string; items: ChatModelChoice[] }> = []
  const byKey = new Map<string, (typeof groups)[number]>()
  for (const choice of choices) {
    const provider = choice.provider || ''
    const key = provider.toLowerCase() || '(unknown)'
    let group = byKey.get(key)
    if (!group) {
      group = { key, provider, label: providerNameOf(provider, choice.providerLabel), items: [] }
      byKey.set(key, group)
      groups.push(group)
    }
    group.items.push(choice)
  }
  return groups
}

/** 搜索：按模型 ID（含展示名）或提供商展示名做大小写不敏感子串过滤，保留原序。 */
export function filterChatModelChoices(
  choices: readonly ChatModelChoice[],
  keyword: string,
  providerNameOf: (provider?: string, fallback?: string) => string,
): ChatModelChoice[] {
  const q = keyword.trim().toLowerCase()
  if (!q) return [...choices]
  return choices.filter(choice => {
    const id = choice.id.toLowerCase()
    const name = (choice.name || '').toLowerCase()
    const prov = providerNameOf(choice.provider, choice.providerLabel).toLowerCase()
    return id.includes(q) || name.includes(q) || prov.includes(q)
  })
}

/** 当前选中判定：模型名大小写不敏感比对。 */
export function isChatModelSelected(choice: ChatModelChoice, selected: string | null | undefined): boolean {
  const want = String(selected ?? '').trim().toLowerCase()
  return want.length > 0 && choice.id.toLowerCase() === want
}

/** 从管理视图取可渲染的模型行（兼容旧后端缺 models 字段）。 */
export function manageModelsOf(view: ManageView | null | undefined): ManageModel[] {
  return Array.isArray(view?.models) ? view!.models! : []
}

/** 从会话首屏态取对外模型目录（旧后端 / 缺字段时返回 null，调用方回退 manage 两路）。 */
export function sessionModelsOf(session: Pick<SessionPayload, 'models'> | null | undefined): SessionPayload['models'] | null {
  const models = (session as { models?: unknown } | null | undefined)?.models
  return Array.isArray(models) ? (models as SessionPayload['models']) : null
}
