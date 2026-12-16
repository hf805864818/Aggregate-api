/**
 * 手机端模型管理增强 —— 纯逻辑（N-09 获取上游目录 / N-10 提供商与自定义模型管理）。
 *
 * 不依赖 React / DOM / fetch，便于 `node --test` 直接覆盖：
 *   · 提供商栏分组与筛选、逐家获取行模型、状态筛选；
 *   · 自定义提供商「拉取 → 差异对比（未添加/已添加/已失效）→ 导入/清理」；
 *   · 自定义提供商的整表保存草稿（与桌面 models-custom-source 同口径）；
 *   · 模型配置（启停 / 思考等级 / 别名映射 / 能力位）的读写转换。
 */
import {
  activeModelBindings,
  disableOtherModelBindings,
  exactModelId,
  normalizeModelBindingStates,
  sameModelId,
} from '../../../ui-shared/models-bindings'
import {
  CAPABILITY_KEYS,
  REASONING_LEVELS_KEY,
  normalizeCapabilities,
  normalizeCapability,
  normalizeOverrides,
  normalizeReasoningLevel,
  normalizeReasoningLevels,
  type CapabilityPatchValue,
  type CapabilitySource,
} from '../../../ui-shared/model-capability'

const CUSTOM_PROTOCOLS = new Set([
  'chat_completions', 'responses', 'anthropic', 'gemini', 'images',
  'embeddings', 'rerank', 'decisions', 'systemone',
])

export const STANDARD_REASONING_OPTIONS = ['minimal', 'low', 'medium', 'high', 'xhigh'] as const

export type ModelTestCapabilityKey = typeof CAPABILITY_KEYS[number]

export function isCustomProviderId(id?: string | null): boolean {
  return typeof id === 'string' && id.startsWith('custom-')
}

export function normModelId(value: unknown): string {
  return String(value ?? '').trim().toLowerCase()
}

export function dedupeModelIds(raw: unknown): string[] {
  const values = Array.isArray(raw) ? raw : []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of values) {
    const id = String(item ?? '').trim()
    const key = normModelId(id)
    if (!id || seen.has(key)) continue
    seen.add(key)
    out.push(id)
  }
  return out
}

export function normalizeCustomProtocol(value: unknown): string | null {
  const text = String(value ?? '').trim()
  return CUSTOM_PROTOCOLS.has(text) ? text : null
}

export function isUsableAccount(account: {
  enabled?: boolean
  available?: boolean
  hasCredentials?: boolean
} | null | undefined): boolean {
  return Boolean(account) && account?.enabled !== false && account?.available !== false && account?.hasCredentials !== false
}

export function accountDisplayName(account: {
  id?: string
  name?: string
  nickname?: string
  email?: string
  nameCustom?: boolean
} | null | undefined): string {
  if (!account) return ''
  if (account.nameCustom === true && account.name) return String(account.name)
  return String(account.nickname || account.name || account.email || account.id || '').trim()
}

export type ProviderAccountLike = {
  id?: string
  provider?: string
  name?: string
  nickname?: string
  email?: string
  nameCustom?: boolean
  enabled?: boolean
  available?: boolean
  hasCredentials?: boolean
}

export function providerSourceAccounts<T extends ProviderAccountLike>(
  accounts: readonly T[] | null | undefined,
  providerId: string,
): T[] {
  const list = Array.isArray(accounts) ? accounts : []
  return list.filter(account => String(account?.provider ?? '') === providerId && isUsableAccount(account))
}

export function selectSourceAccountId(
  accounts: readonly ProviderAccountLike[] | null | undefined,
  providerId: string,
  saved?: string,
  reported?: string,
): { accounts: ProviderAccountLike[]; selected: string } {
  const list = providerSourceAccounts(accounts, providerId)
  if (!list.length) return { accounts: [], selected: '' }
  const has = (id?: string) => Boolean(id) && list.some(account => String(account.id) === String(id))
  const selected = has(saved) ? String(saved) : has(reported) ? String(reported) : String(list[0].id || '')
  return { accounts: list, selected }
}

/* ─── 自定义提供商模型 → 管理页行 ─────────────────────────── */

export type CustomProviderModelLike = {
  id?: string
  enabled?: boolean
  reasoning?: string
  protocol?: string
  kind?: string
  capabilities?: Record<string, unknown>
  supports_image_generation?: boolean
  supports_image_editing?: boolean
  supports_embeddings?: boolean
  supports_rerank?: boolean
  supports_decisions?: boolean
  reasoningLevels?: string[] | null
  pricing?: unknown
}

export type CustomProviderLike = {
  id?: string
  name?: string
  label?: string
  protocol?: string
  baseUrl?: string
  enabled?: boolean
  models?: CustomProviderModelLike[]
  mappings?: Array<{ alias?: string; target?: string; enabled?: boolean; reasoning?: string }>
}

export type ManageModelRow = {
  id?: string
  name?: string
  provider?: string
  providerLabel?: string
  source?: string
  kind?: string
  enabled?: boolean
  aliases?: string[]
  reasoning?: string | null
  protocol?: string
  supports_image_generation?: boolean
  supports_image_editing?: boolean
  effectiveProtocol?: string
  supports_embeddings?: boolean
  supports_rerank?: boolean
  supports_decisions?: boolean
  toolCallingMode?: string | null
  reasoningLevels?: string[] | null
  pricing?: import('./pricing').ModelPricingInfo | null
  capabilities?: Record<string, unknown> | null
  capOverrides?: string[] | null
  capSources?: Record<string, string> | null
  [key: string]: unknown
}

export function buildCustomManageModels(providers: readonly CustomProviderLike[]): ManageModelRow[] {
  const result: ManageModelRow[] = []
  for (const cp of Array.isArray(providers) ? providers : []) {
    if (!isCustomProviderId(cp?.id)) continue
    const label = cp.name || cp.label || cp.id || ''
    const rawMappings = Array.isArray(cp.mappings) ? cp.mappings : []
    const rawModels = Array.isArray(cp.models) ? cp.models : []
    for (const item of rawModels) {
      const id = String(item?.id ?? '').trim()
      if (!id) continue
      const normId = id.toLowerCase()
      const aliases = rawMappings
        .filter((m: { alias?: string; target?: string }) => {
          const alias = String(m?.alias ?? '').trim()
          const target = String(m?.target ?? '').trim()
          return alias && target.toLowerCase() === normId && alias !== id
        })
        .map((m: { alias?: string; target?: string }) => String(m.alias).trim())
      result.push({
        id,
        name: id,
        provider: cp.id,
        providerLabel: label,
        source: 'custom',
        enabled: item.enabled !== false,
        aliases,
        reasoning: typeof item.reasoning === 'string' ? item.reasoning : '',
        ...(item.protocol ? { protocol: item.protocol } : {}),
        kind: item.kind,
        supports_image_generation: item.supports_image_generation,
        supports_image_editing: item.supports_image_editing,
        supports_embeddings: item.supports_embeddings,
        supports_rerank: item.supports_rerank,
        supports_decisions: item.supports_decisions,
        reasoningLevels: item.reasoningLevels ?? null,
        pricing: (item.pricing as import('./pricing').ModelPricingInfo | null | undefined) ?? null,
        capabilities: item.capabilities ?? null,
      })
    }
  }
  return result
}

/* ─── 提供商栏 / 筛选 ─────────────────────────────────────── */

export type ManageProviderMeta = {
  provider?: string
  providerLabel?: string
  count?: number
  source?: string
  refreshedAt?: number
  settingsAvailable?: boolean
}

export type ProviderRailItem = {
  id: string
  label: string
  custom: boolean
  count: number
  pending: boolean
  baseUrl?: string
}

export function buildProviderRail(
  providerMetas: readonly ManageProviderMeta[] | null | undefined,
  customProviders: readonly CustomProviderLike[] | null | undefined,
  models: readonly ManageModelRow[] | null | undefined,
): { builtin: ProviderRailItem[]; custom: ProviderRailItem[] } {
  const counts = new Map<string, number>()
  for (const model of models || []) {
    const key = String(model.provider || '')
    if (!key) continue
    counts.set(key, (counts.get(key) || 0) + 1)
  }
  const builtinSeen = new Set<string>()
  const builtin: ProviderRailItem[] = []
  for (const meta of providerMetas || []) {
    const id = String(meta?.provider || '')
    if (!id || builtinSeen.has(id)) continue
    builtinSeen.add(id)
    const count = typeof meta.count === 'number' ? meta.count : counts.get(id) || 0
    builtin.push({
      id,
      label: String(meta.providerLabel || id),
      custom: false,
      count,
      pending: count === 0,
    })
  }
  for (const model of models || []) {
    const id = String(model.provider || '')
    if (!id || isCustomProviderId(id) || builtinSeen.has(id)) continue
    builtinSeen.add(id)
    builtin.push({
      id,
      label: String(model.providerLabel || id),
      custom: false,
      count: counts.get(id) || 0,
      pending: false,
    })
  }
  const custom: ProviderRailItem[] = []
  for (const cp of customProviders || []) {
    const id = String(cp?.id || '')
    if (!id) continue
    const count = Array.isArray(cp.models) ? cp.models.filter(item => String(item?.id ?? '').trim()).length : 0
    custom.push({
      id,
      label: String(cp.name || cp.label || id),
      custom: true,
      count,
      pending: count === 0,
      baseUrl: cp.baseUrl,
    })
  }
  return { builtin, custom }
}

export function filterModelsByProviderKeyword<T extends ManageModelRow>(
  models: readonly T[],
  providerFilter: string,
  keyword: string,
  providerNameOf: (provider?: string, fallback?: string) => string,
): T[] {
  const q = keyword.trim().toLowerCase()
  const provider = providerFilter.trim()
  return models.filter(model => {
    if (provider && provider !== 'all' && String(model.provider || '') !== provider) return false
    if (!q) return true
    const id = String(model.id || model.name || '').toLowerCase()
    const prov = providerNameOf(model.provider, model.providerLabel).toLowerCase()
    const aliases = (model.aliases || []).join(' ').toLowerCase()
    return id.includes(q) || prov.includes(q) || aliases.includes(q)
  })
}

/* ─── N-09 逐家获取行模型 ─────────────────────────────────── */

export type FetchResultItem = {
  provider?: string
  providerLabel?: string
  status?: 'refreshed' | 'failed' | 'skipped' | string
  count?: number | null
  refreshedAt?: number | null
  fixed?: boolean
  message?: string | null
  accountId?: string
}

export type FetchStatusFilter = 'all' | 'unfetched' | 'fetched' | 'failed'

export type FetchRow = {
  provider: string
  label: string
  count: number
  refreshedAt: number
  item?: FetchResultItem
  state: 'unfetched' | 'fetched' | 'failed'
}

export function mergeFetchResults(previous: readonly FetchResultItem[], items: readonly FetchResultItem[]): FetchResultItem[] {
  const byProvider = new Map(items.map(item => [String(item?.provider || ''), item]))
  const merged = previous.map(item => byProvider.get(String(item?.provider || '')) ?? item)
  const known = new Set(merged.map(item => String(item?.provider || '')))
  for (const item of items) {
    const id = String(item?.provider || '')
    if (!known.has(id)) {
      merged.push(item)
      known.add(id)
    }
  }
  return merged
}

export function buildFetchRows(
  providers: readonly ManageProviderMeta[],
  results: readonly FetchResultItem[],
  options: { keyword?: string; filter?: FetchStatusFilter } = {},
): FetchRow[] {
  const byProvider = new Map<string, FetchResultItem>()
  for (const item of results || []) byProvider.set(String(item?.provider || ''), item)
  const rows: FetchRow[] = []
  const seen = new Set<string>()
  const pushRow = (meta: { provider?: string; providerLabel?: string; count?: number; refreshedAt?: number }, fallbackLabel?: string) => {
    const provider = String(meta?.provider || '')
    if (!provider || seen.has(provider)) return
    seen.add(provider)
    const item = byProvider.get(provider)
    const refreshedAt = Number(item?.refreshedAt ?? meta.refreshedAt ?? 0) || 0
    let state: FetchRow['state'] = 'unfetched'
    if (item?.status === 'failed') state = 'failed'
    else if (item?.status === 'refreshed' || item?.status === 'skipped' || refreshedAt > 0) state = 'fetched'
    rows.push({
      provider,
      label: String(item?.providerLabel || meta.providerLabel || fallbackLabel || provider),
      count: Number(item?.count ?? meta.count ?? 0) || 0,
      refreshedAt,
      item,
      state,
    })
  }
  for (const meta of providers || []) pushRow(meta)
  for (const item of results || []) {
    if (!seen.has(String(item?.provider || ''))) {
      pushRow({ provider: item.provider, providerLabel: item.providerLabel }, item.providerLabel)
    }
  }
  const keyword = String(options.keyword || '').trim().toLowerCase()
  const filter = options.filter || 'all'
  const filtered = rows.filter(row => {
    if (filter === 'unfetched' && row.state !== 'unfetched') return false
    if (filter === 'fetched' && row.state !== 'fetched') return false
    if (filter === 'failed' && row.state !== 'failed') return false
    if (!keyword) return true
    return row.label.toLowerCase().includes(keyword) || row.provider.toLowerCase().includes(keyword)
  })
  // 未获取的排最前（组内保持原序），让新加账号的家一眼可见
  return [...filtered.filter(row => row.state === 'unfetched' && !row.item), ...filtered.filter(row => !(row.state === 'unfetched' && !row.item))]
}

export function fetchSummary(rows: readonly FetchRow[]): { total: number; done: number; failed: number; unfetched: number } {
  let done = 0
  let failed = 0
  let unfetched = 0
  for (const row of rows) {
    if (row.state === 'failed') failed++
    else if (row.state === 'fetched') done++
    else unfetched++
  }
  return { total: rows.length, done, failed, unfetched }
}

/* ─── 自定义提供商差异对比与整表保存草稿 ─────────────────── */

export type ManagedModelEntry = { id: string; aliases: string[] }

export function managedModelsOfProvider(provider: CustomProviderLike | null | undefined): ManagedModelEntry[] {
  const models = Array.isArray(provider?.models) ? provider!.models! : []
  const mappings = Array.isArray(provider?.mappings) ? provider!.mappings! : []
  const aliasesByTarget = new Map<string, string[]>()
  for (const mapping of mappings) {
    const alias = String(mapping?.alias ?? '').trim()
    const target = String(mapping?.target ?? '').trim()
    const aliasKey = normModelId(alias)
    const targetKey = normModelId(target)
    if (!alias || !target || aliasKey === targetKey) continue
    const bucket = aliasesByTarget.get(targetKey)
    if (bucket) {
      if (!bucket.some(existing => normModelId(existing) === aliasKey)) bucket.push(alias)
    } else {
      aliasesByTarget.set(targetKey, [alias])
    }
  }
  const seen = new Set<string>()
  const out: ManagedModelEntry[] = []
  for (const model of models) {
    const id = String(model?.id ?? '').trim()
    const key = normModelId(id)
    if (!id || seen.has(key)) continue
    seen.add(key)
    out.push({ id, aliases: aliasesByTarget.get(key) ?? [] })
  }
  return out
}

export type CustomDiffRow =
  | { kind: 'unadded'; id: string }
  | { kind: 'added'; id: string }
  | { kind: 'stale'; id: string; local: ManagedModelEntry }

export type CustomDiff = {
  upstream: string[]
  unadded: string[]
  added: string[]
  stale: ManagedModelEntry[]
  rows: CustomDiffRow[]
}

export function diffCustomProviderModels(
  upstreamRaw: readonly unknown[] | null | undefined,
  local: readonly ManagedModelEntry[] | null | undefined,
): CustomDiff {
  const upstream = dedupeModelIds(upstreamRaw)
  const localList = Array.isArray(local) ? local : []
  const managedSet = new Set(localList.map(item => normModelId(item.id)))
  const upstreamSet = new Set(upstream.map(normModelId))
  const unadded = upstream.filter(id => !managedSet.has(normModelId(id)))
  const added = upstream.filter(id => managedSet.has(normModelId(id)))
  // 上游返回空列表时不判失效，避免上游异常返回空清单误标全部本地模型
  const stale = upstream.length > 0 ? localList.filter(item => !upstreamSet.has(normModelId(item.id))) : []
  const rows: CustomDiffRow[] = [
    ...unadded.map(id => ({ kind: 'unadded' as const, id })),
    ...stale.map(local => ({ kind: 'stale' as const, id: local.id, local })),
    ...added.map(id => ({ kind: 'added' as const, id })),
  ]
  return { upstream, unadded, added, stale, rows }
}

export function filterCustomDiffRows(rows: readonly CustomDiffRow[], tab: 'all' | 'unadded' | 'added' | 'stale', keyword: string): CustomDiffRow[] {
  const q = keyword.trim().toLowerCase()
  return rows.filter(row => {
    if (tab !== 'all' && row.kind !== tab) return false
    if (!q) return true
    return row.id.toLowerCase().includes(q)
  })
}

export type DraftModel = {
  id: string
  enabled: boolean
  reasoning: string
  protocol?: string
  capabilities?: Record<string, number | boolean | string[]>
}

export type DraftMapping = { alias: string; target: string; enabled: boolean; reasoning: string }

export type CustomProviderDraft = { models: DraftModel[]; mappings: DraftMapping[] }

function sparseCapabilities(value: unknown): Record<string, number | boolean | string[]> | undefined {
  const normalized = normalizeCapabilities(value)
  const result: Record<string, number | boolean | string[]> = {}
  for (const key of CAPABILITY_KEYS) {
    const item = normalized[key]
    if (typeof item === 'number' || typeof item === 'boolean') result[key] = item
  }
  if (value && typeof value === 'object') {
    const rawLevels = (value as Record<string, unknown>)[REASONING_LEVELS_KEY]
    const levels = normalizeReasoningLevels(rawLevels)
    if (levels !== null) result[REASONING_LEVELS_KEY] = levels
  }
  return Object.keys(result).length ? result : undefined
}

export function customProviderDraft(provider: CustomProviderLike | null | undefined): CustomProviderDraft {
  const models: DraftModel[] = (Array.isArray(provider?.models) ? provider!.models! : [])
    .map(model => {
      const draft: DraftModel = {
        id: String(model?.id ?? '').trim(),
        enabled: model?.enabled !== false,
        reasoning: typeof model?.reasoning === 'string' ? model.reasoning : '',
      }
      const protocol = normalizeCustomProtocol(model?.protocol)
      if (protocol) draft.protocol = protocol
      const caps = sparseCapabilities(model?.capabilities)
      if (caps) draft.capabilities = caps
      return draft
    })
    .filter(model => model.id)
  const mappings: DraftMapping[] = (Array.isArray(provider?.mappings) ? provider!.mappings! : [])
    .map(mapping => ({
      alias: String(mapping?.alias ?? '').trim(),
      target: String(mapping?.target ?? '').trim(),
      enabled: mapping?.enabled !== false,
      reasoning: typeof mapping?.reasoning === 'string' ? mapping.reasoning : '',
    }))
    .filter(mapping => mapping.alias && mapping.target)
  for (const model of models) {
    const legacy = mappings.find(mapping => exactModelId(mapping.alias, model.id) && sameModelId(mapping.target, model.id))
    if (!legacy) continue
    model.enabled = model.enabled && legacy.enabled
    model.reasoning = legacy.reasoning || model.reasoning
  }
  const cleaned = mappings.filter(mapping =>
    !models.some(model => exactModelId(mapping.alias, model.id) && sameModelId(mapping.target, model.id)),
  )
  normalizeModelBindingStates(models, cleaned)
  return { models, mappings: cleaned }
}

export function customProviderSavePayload(providerId: string, draft: CustomProviderDraft): {
  providerId: string
  models: DraftModel[]
  mappings: DraftMapping[]
} {
  return { providerId, models: draft.models, mappings: draft.mappings }
}

/** 导入上游模型 ID 到草稿（已存在跳过；与启用中绑定冲突时报错）。 */
export function importCustomModels(
  draft: CustomProviderDraft,
  modelIds: readonly unknown[],
): { draft: CustomProviderDraft; added: number; skipped: number } {
  const next: CustomProviderDraft = {
    models: draft.models.map(model => ({ ...model })),
    mappings: draft.mappings.map(mapping => ({ ...mapping })),
  }
  let added = 0
  let skipped = 0
  for (const raw of modelIds) {
    const id = String(raw ?? '').trim()
    if (!id) continue
    if (next.models.some(model => sameModelId(model.id, id))) {
      skipped++
      continue
    }
    if (activeModelBindings(next.models, next.mappings, id, id).length) {
      throw new Error(`model_binding_conflict:${id}`)
    }
    next.models.push({ id, enabled: true, reasoning: '' })
    added++
  }
  return { draft: next, added, skipped }
}

/** 从草稿移除模型（连带删除 target 指向它们的映射）。 */
export function removeCustomModels(
  draft: CustomProviderDraft,
  ids: readonly unknown[],
): { draft: CustomProviderDraft; removed: number; removedMappings: number } {
  const keys = new Set((Array.isArray(ids) ? ids : []).map(normModelId).filter(Boolean))
  if (!keys.size) {
    return { draft: { models: [...draft.models], mappings: [...draft.mappings] }, removed: 0, removedMappings: 0 }
  }
  const beforeModels = draft.models.length
  const beforeMappings = draft.mappings.length
  const models = draft.models.filter(model => !keys.has(normModelId(model.id)))
  const mappings = draft.mappings.filter(mapping => !keys.has(normModelId(mapping.target)))
  return {
    draft: { models, mappings },
    removed: beforeModels - models.length,
    removedMappings: beforeMappings - mappings.length,
  }
}

export function patchCustomModel(
  draft: CustomProviderDraft,
  modelId: string,
  patch: {
    enabled?: boolean
    reasoning?: string
    protocol?: string | null
    capabilities?: Record<string, CapabilityPatchValue>
  },
): CustomProviderDraft {
  const next: CustomProviderDraft = {
    models: draft.models.map(model => ({ ...model })),
    mappings: draft.mappings.map(mapping => ({ ...mapping })),
  }
  const model = next.models.find(item => sameModelId(item.id, modelId))
  if (!model) throw new Error(`model_not_found:${modelId}`)
  if (patch.enabled === true) disableOtherModelBindings(next.models, next.mappings, model.id, model.id)
  if (patch.enabled !== undefined) {
    model.enabled = patch.enabled
    if (patch.enabled === true) {
      normalizeModelBindingStates(next.models, next.mappings)
    }
  }
  if (patch.reasoning !== undefined) model.reasoning = String(patch.reasoning ?? '')
  if (patch.protocol !== undefined) {
    const protocol = normalizeCustomProtocol(patch.protocol)
    if (protocol) model.protocol = protocol
    else delete model.protocol
  }
  if (patch.capabilities) {
    const merged: Record<string, number | boolean | string[]> = { ...(model.capabilities || {}) }
    for (const [key, value] of Object.entries(patch.capabilities)) {
      if (value === null || value === undefined) delete merged[key]
      else merged[key] = value
    }
    if (Object.keys(merged).length > 0) model.capabilities = merged
    else delete model.capabilities
  }
  return next
}

export function setCustomBinding(
  draft: CustomProviderDraft,
  alias: string,
  target: string,
  patch: { enabled?: boolean; reasoning?: string; create?: boolean },
): CustomProviderDraft {
  const next: CustomProviderDraft = {
    models: draft.models.map(model => ({ ...model })),
    mappings: draft.mappings.map(mapping => ({ ...mapping })),
  }
  const a = String(alias).trim()
  const t = String(target).trim()
  if (!a || !t) throw new Error('missing_alias_or_target')
  const targetModel = next.models.find(item => sameModelId(item.id, t))
  const canonicalTarget = targetModel ? targetModel.id : t
  const isDefault = exactModelId(a, canonicalTarget)
  const existing = next.mappings.find(item => exactModelId(item.alias, a) && sameModelId(item.target, canonicalTarget))
  if (patch.create && (isDefault || existing)) throw new Error(`binding_exists:${a}`)
  if (!existing && patch.create === false && !isDefault) throw new Error(`mapping_not_found:${a}`)
  if (isDefault) {
    if (!targetModel) throw new Error(`model_not_found:${t}`)
    if (patch.enabled === true) disableOtherModelBindings(next.models, next.mappings, a, canonicalTarget)
    if (patch.enabled !== undefined) targetModel.enabled = patch.enabled
    if (patch.reasoning !== undefined) targetModel.reasoning = String(patch.reasoning ?? '')
    normalizeModelBindingStates(next.models, next.mappings)
    return next
  }
  if (existing) {
    if (patch.enabled === true) disableOtherModelBindings(next.models, next.mappings, a, canonicalTarget)
    if (patch.enabled !== undefined) existing.enabled = patch.enabled
    if (patch.reasoning !== undefined) existing.reasoning = String(patch.reasoning ?? '')
    normalizeModelBindingStates(next.models, next.mappings)
    return next
  }
  if (patch.enabled === false) throw new Error(`mapping_not_found:${a}`)
  if (!targetModel) throw new Error(`model_not_found:${t}`)
  if (activeModelBindings(next.models, next.mappings, a, canonicalTarget).length) {
    throw new Error(`binding_conflict:${a}`)
  }
  disableOtherModelBindings(next.models, next.mappings, a, canonicalTarget)
  next.mappings.push({ alias: a, target: canonicalTarget, enabled: patch.enabled ?? true, reasoning: String(patch.reasoning ?? '') })
  normalizeModelBindingStates(next.models, next.mappings)
  return next
}

export function removeCustomMapping(draft: CustomProviderDraft, alias: string, target: string): CustomProviderDraft {
  const next: CustomProviderDraft = {
    models: draft.models.map(model => ({ ...model })),
    mappings: draft.mappings.map(mapping => ({ ...mapping })),
  }
  const targetModel = next.models.find(model => sameModelId(model.id, target))
  const a = String(alias).trim()
  if (targetModel && exactModelId(a, targetModel.id)) throw new Error('default_binding_undeletable')
  const before = next.mappings.length
  next.mappings = next.mappings.filter(item => !(exactModelId(item.alias, a) && sameModelId(item.target, target)))
  if (next.mappings.length === before) throw new Error(`mapping_not_found:${a}`)
  return next
}

/* ─── 模型配置 / 能力位 ─────────────────────────────────── */

export type CapabilityDraft = Record<ModelTestCapabilityKey, string>

export function buildCapabilityDraft(
  capabilities: unknown,
  overrides?: unknown,
): CapabilityDraft {
  const normalized = normalizeCapabilities(capabilities)
  const setKeys = new Set(normalizeOverrides(overrides))
  const draft = {} as CapabilityDraft
  for (const key of CAPABILITY_KEYS) {
    const value = normalized[key]
    if (key === 'maxInputTokens' || key === 'maxOutputTokens') {
      draft[key] = typeof value === 'number' ? String(value) : ''
    } else {
      draft[key] = setKeys.has(key) && typeof value === 'boolean' ? (value ? 'on' : 'off') : (typeof value === 'boolean' ? (value ? 'on' : 'off') : 'inherit')
    }
  }
  return draft
}

export function buildCapabilityPatch(draft: CapabilityDraft): {
  patch: Record<string, CapabilityPatchValue>
  errorKey: ModelTestCapabilityKey | null
} {
  const patch: Record<string, CapabilityPatchValue> = {}
  for (const key of CAPABILITY_KEYS) {
    const raw = String(draft[key] ?? '').trim()
    if (key === 'maxInputTokens' || key === 'maxOutputTokens') {
      if (!raw) {
        patch[key] = null
        continue
      }
      const normalized = normalizeCapability(key, raw)
      if (normalized === null) return { patch, errorKey: key }
      patch[key] = normalized
    } else {
      patch[key] = raw === 'on' ? true : raw === 'off' ? false : null
    }
  }
  return { patch, errorKey: null }
}

export function capabilitySourceHint(model: { capSources?: Record<string, string> | null } | null | undefined, key: ModelTestCapabilityKey): CapabilitySource | '' {
  const raw = model?.capSources?.[key]
  return raw === 'upstream' || raw === 'modelsdev' || raw === 'user' || raw === 'gateway' ? raw : ''
}

export function reasoningOptions(model: { reasoningLevels?: string[] | null }, globalLevels?: readonly string[] | null): string[] {
  const declared = Array.isArray(model?.reasoningLevels)
    ? model!.reasoningLevels!.filter((level): level is string => typeof level === 'string' && level.trim().length > 0)
    : []
  if (declared.length) return declared
  const global = Array.isArray(globalLevels)
    ? globalLevels.filter((level): level is string => typeof level === 'string' && level.trim().length > 0)
    : []
  if (global.length) return global
  return [...STANDARD_REASONING_OPTIONS]
}

export function normalizeReasoningValue(raw: unknown): string | null {
  return normalizeReasoningLevel(raw)
}

export function modelDefaultReasoning(
  model: ManageModelRow,
  mappings: readonly { alias?: string; target?: string; provider?: string; reasoning?: string | null }[] | null | undefined,
): string {
  if (isCustomProviderId(model.provider)) return String(model.reasoning ?? '')
  const id = String(model.id || model.name || '')
  const hit = (mappings || []).find(mapping =>
    exactModelId(mapping?.alias, id)
    && sameModelId(mapping?.target, id)
    && (!mapping?.provider || sameModelId(mapping.provider, model.provider)),
  )
  return typeof hit?.reasoning === 'string' ? hit.reasoning : ''
}

export function modelAliasMappings(
  model: ManageModelRow,
  mappings: readonly { alias?: string; target?: string; provider?: string; enabled?: boolean; reasoning?: string | null; isDefault?: boolean; dangling?: boolean }[] | null | undefined,
): Array<{ alias: string; target: string; provider?: string; enabled: boolean; reasoning: string; isDefault: boolean }> {
  const id = String(model.id || model.name || '')
  const out: Array<{ alias: string; target: string; provider?: string; enabled: boolean; reasoning: string; isDefault: boolean }> = []
  for (const mapping of mappings || []) {
    const alias = String(mapping?.alias ?? '')
    const target = String(mapping?.target ?? '')
    if (!alias || !target) continue
    if (!sameModelId(target, id)) continue
    if (mapping?.provider && model.provider && !sameModelId(mapping.provider, model.provider)) continue
    out.push({
      alias,
      target,
      provider: mapping.provider,
      enabled: mapping.enabled !== false,
      reasoning: typeof mapping.reasoning === 'string' ? mapping.reasoning : '',
      isDefault: Boolean(mapping.isDefault) || exactModelId(alias, id),
    })
  }
  return out
}

export function modelHasPendingFetch(meta: ManageProviderMeta | null | undefined): boolean {
  if (!meta) return false
  const count = Number(meta.count ?? 0)
  return count === 0 || meta.source === 'none'
}
