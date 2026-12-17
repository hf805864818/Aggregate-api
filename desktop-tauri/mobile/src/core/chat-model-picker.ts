/**
 * 对话模型选择器的候选清单纯逻辑（ChatView 的「选择对话模型」抽屉）。
 *
 * 数据源必须与「模型管理」页同口径：`GET /api/models/manage` 只含内置/插件提供商，
 * 自定义提供商（`custom-` 前缀）的模型在 `GET /api/custom-providers` 里 —— 只读前者
 * 时抽屉会把自定义提供商的模型整批漏掉。本模块把两路数据合成一张扁平清单，
 * 同家同 id 去重、跨家同名保留（路由按主备），并排除非对话模型。
 *
 * 不依赖 React / DOM / fetch，便于 `node --test` 直接覆盖。
 */
import type { CustomProviderSummary, ManageModel, ManageView } from './api'

export type ChatModelChoice = {
  /** 对外模型名（提交给 /api/assistant/chat 的 model）。 */
  id: string
  provider: string
  /** 提供商展示名兜底；空串表示交给 providerDisplayName(provider) 查表。 */
  providerLabel: string
}

type ModelLike = {
  id?: string
  name?: string
  provider?: string
  providerLabel?: string
  enabled?: boolean
  kind?: string
  protocol?: string
  supports_image_generation?: boolean
  supports_image_editing?: boolean
  supports_embeddings?: boolean
  supports_rerank?: boolean
  supports_decisions?: boolean
}

const NON_CHAT_KINDS = new Set(['image', 'embedding', 'rerank', 'decision'])
const NON_CHAT_PROTOCOLS = new Set(['images', 'embeddings', 'rerank', 'decisions', 'systemone'])

/** 与桌面端 assistant-models.ts 的 modelOptionsFrom 同口径：非对话用途的模型不进对话选择器。 */
export function isChatCapableModel(model: ModelLike | null | undefined): boolean {
  if (!model || typeof model !== 'object') return false
  if (typeof model.kind === 'string' && NON_CHAT_KINDS.has(model.kind)) return false
  if (typeof model.protocol === 'string' && NON_CHAT_PROTOCOLS.has(model.protocol.trim().toLowerCase())) return false
  return model.supports_image_generation !== true
    && model.supports_image_editing !== true
    && model.supports_embeddings !== true
    && model.supports_rerank !== true
    && model.supports_decisions !== true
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
    // 的「一条模型行一个对外名」同形。
    const seenAliases = new Set<string>()
    for (const mapping of mappings) {
      const alias = String(mapping?.alias || '').trim()
      const target = String(mapping?.target || '').trim()
      if (!alias || !target || alias.toLowerCase() === target.toLowerCase()) continue
      if (mapping?.enabled === false) continue
      if (seenAliases.has(alias.toLowerCase())) continue
      const targetRow = models.find(item => String(item?.id || '').trim().toLowerCase() === target.toLowerCase())
      if (!targetRow || targetRow.enabled === false) continue
      const targetExplicit = String(targetRow.protocol || '').trim().toLowerCase()
      const targetKind = targetRow.kind && NON_CHAT_KINDS.has(targetRow.kind) ? targetRow.kind : undefined
      if ((targetExplicit && NON_CHAT_PROTOCOLS.has(targetExplicit)) || targetKind) continue
      seenAliases.add(alias.toLowerCase())
      out.push({
        id: alias,
        name: alias,
        provider: id,
        providerLabel: String(provider.name || provider.label || id),
        enabled: true,
        protocol: providerProtocol,
      })
    }
  }
  return out
}

/**
 * 把管理视图 + 自定义提供商合成对话模型候选清单。
 *
 * 顺序：`/api/models/manage` 的行原序（后端已把默认启用的排前、按提供商/目录顺序），
 * 其后追加自定义提供商（按创建顺序）的模型与别名。每条都要求 `enabled !== false`。
 */
export function buildChatModelChoices(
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
  for (const row of rows) {
    if (row.enabled === false) continue
    if (!isChatCapableModel(row)) continue
    const id = String(row.id || row.name || '').trim()
    if (!id) continue
    const provider = String(row.provider || '').trim()
    if (!provider) continue
    const key = `${provider.toLowerCase()}\u0000${id.toLowerCase()}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ id, provider, providerLabel: String(row.providerLabel || '') })
  }
  return out
}

/** 搜索：按模型 ID 或提供商展示名做大小写不敏感子串过滤，保留原序。 */
export function filterChatModelChoices(
  choices: readonly ChatModelChoice[],
  keyword: string,
  providerNameOf: (provider?: string, fallback?: string) => string,
): ChatModelChoice[] {
  const q = keyword.trim().toLowerCase()
  if (!q) return [...choices]
  return choices.filter(choice => {
    const id = choice.id.toLowerCase()
    const prov = providerNameOf(choice.provider, choice.providerLabel).toLowerCase()
    return id.includes(q) || prov.includes(q)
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
