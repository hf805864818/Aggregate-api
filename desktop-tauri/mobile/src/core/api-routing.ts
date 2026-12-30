import type { TraceRow } from './routing-exec'
export type { TraceRow } from './routing-exec'
import { apiCall } from './client'
import type { RouteQueuePayload, RouteSettings } from './api'
import type { AccountSortRule, AccountSorting } from '../../../ui-shared/account-sorting'
import type { ErrorPolicyView, ErrorSettings } from '../../../ui-shared/routing-errors-types'
import type { ParallelPolicyView, ParallelSettings } from '../../../ui-shared/routing-parallel-types'

export type { AccountSortRule, AccountSorting } from '../../../ui-shared/account-sorting'

export type {
  CooldownMode,
  CooldownScope,
  ErrorAction,
  ErrorKind,
  ErrorPolicyView,
  ErrorRule,
  ErrorRuleScene,
  ErrorSettings,
  PluginErrorRule,
  ProviderRuleEntry,
  RateLimitMatchMode,
} from '../../../ui-shared/routing-errors-types'

export {
  actionLabels,
  autoRuleName,
  cooldownSummary,
  describeRulePlain,
  errorPolicyValidation,
  kindLabels,
  matchesPluginRuleOverride,
  mergeProviderRules,
  providerRuleSummary,
  rateMatchModeOf,
  ruleLabel,
  rulePresets,
  ruleSceneOf,
  sceneOptions,
  scopeLabels,
  toErrorRule,
  upsertErrorOverride,
} from '../../../ui-shared/routing-errors-types'

export type {
  ParallelCandidate,
  ParallelOverride,
  ParallelPolicyView,
  ParallelSettings,
  ParallelSpreadMode,
  ParallelTarget,
  ParallelTriggerMode,
} from '../../../ui-shared/routing-parallel-types'

export {
  effectiveParallelFor,
  findTargetOverride,
  isTargetEnabled,
  parallelPolicyValidation,
  withTargetOverride,
} from '../../../ui-shared/routing-parallel-types'

export type RouteProviderScope = 'all' | 'selected'
export type RouteMemberAccountScope = 'all' | 'selected'
export type RouteAccountOrderMode = 'followGroup' | 'manual'

export type RouteProfile = {
  providerScope?: RouteProviderScope
  providers: string[]
  disabledProviders: string[]
  accountOrder: Record<string, string[]>
  accountOrderMode?: Record<string, RouteAccountOrderMode>
  excludedAccounts: string[]
  strategy?: string
  sticky?: string
  priority?: string
  busyPolicy?: string
}

export type RouteMember = {
  id: string
  provider: string
  model: string
  included: boolean
  accountScope?: RouteMemberAccountScope
  accounts: string[]
  excludedAccounts?: string[]
  accountOrderMode?: RouteAccountOrderMode
}

export type RouteModelMatcher = {
  mode: 'exact' | 'prefix' | 'suffix' | 'contains'
  pattern: string
}

export type RouteGroup = {
  id: string
  name: string
  model: string
  description: string
  ownedBy?: string
  matchers?: RouteModelMatcher[]
  strategy: string
  sticky: string
  priority?: string
  busyPolicy?: string
  members: RouteMember[]
}

export type RouteModelChoice = {
  provider: string
  providerLabel: string
  model: string
  name: string
  accountCount: number
  enabled?: boolean
  isAlias?: boolean
  targetModel?: string
  reasoning?: string
  serviceTier?: string
}

export type RouteGroupsPayload = {
  groups: Array<{ group: RouteGroup; revision: string }>
  newRevision: string
  catalog: RouteModelChoice[]
}

export type RoutingProviderRow = {
  id: string
  label: string
  accountCount: number
  custom: boolean
  available: boolean
}

export type RoutingWorkspaceAccount = {
  id: string
  provider?: string
  name?: string
  displayName?: string
  nickname?: string
  email?: string
  enabled?: boolean
  hasCredentials?: boolean
  priority?: number
  maxConcurrent?: number
  upstreamCooldownUntil?: number | null
  upstreamBlockedReason?: string
  providerCooldown?: { resetAt?: number; message?: string; kind?: string }
  rateLimits?: Record<string, { resetAt?: number; message?: string; kind?: string }>
  routingCooldowns?: Record<string, { resetAt?: number; message?: string; kind?: string }>
  breakerUntil?: number
  [key: string]: unknown
}

export type RoutingLegacyGlobalParticipation = {
  revision: string
  accounts: Array<{
    id: string
    name: string
    provider: string
    providerLabel: string
  }>
}

export type RoutingWorkspace = {
  model: string | null
  customized: boolean
  globalCustomized: boolean
  globalAccountControl?: boolean
  legacyGlobalParticipation?: RoutingLegacyGlobalParticipation | null
  configuredModels: string[]
  models: string[]
  modelLastUsed?: Record<string, number>
  profile: RouteProfile
  inheritedProfile?: RouteProfile
  providers: RoutingProviderRow[]
  accounts: RoutingWorkspaceAccount[]
  sorting?: AccountSorting | null
  queue: RouteQueuePayload
  settings: RouteSettings
  globalSettings?: RouteSettings
  revision?: string
  accountStates?: Record<string, { model: string; resetAt: number; limitedModels: number }>
  metrics?: {
    running?: number
    accountConnections?: Record<string, number>
  }
  stickyCount?: number
  updatedAt: number
}

export type BatchAccountsResult = {
  ok?: string[]
  failed?: Array<{ id: string; error: string }>
  skipped?: Array<{ id: string; name?: string; reason: string }>
  list?: { accounts?: RoutingWorkspaceAccount[] }
}

export type StickyEntry = {
  id: string
  model: string
  accountId: string
  accountName: string
  provider: string
  providerLabel: string
  source: string
  keyPreview: string
  hits: number
  lastSeen: number
  expiresAt: number
}

export type StickyPayload = {
  entries: StickyEntry[]
  now: number
  sticky: string
}

export function fetchRoutingWorkspace(model?: string, signal?: AbortSignal): Promise<RoutingWorkspace> {
  const query = model?.trim() ? `?model=${encodeURIComponent(model.trim())}` : ''
  return apiCall<RoutingWorkspace>(`/api/routing/workspace${query}`, { signal })
}

export function saveRoutingProfile(payload: {
  model?: string | null
  profile?: RouteProfile | null
  revision?: string
  migrateGlobalAccounts?: string
}): Promise<RoutingWorkspace> {
  return apiCall<RoutingWorkspace>('/api/routing/profile', {
    method: 'PUT',
    body: payload,
  })
}

export function fetchRoutingGroups(signal?: AbortSignal): Promise<RouteGroupsPayload> {
  return apiCall<RouteGroupsPayload>('/api/routing/groups', { signal })
}

export function saveRoutingGroup(payload: {
  id: string
  group: RouteGroup | null
  revision: string
}): Promise<RouteGroupsPayload> {
  return apiCall<RouteGroupsPayload>('/api/routing/groups', {
    method: 'PUT',
    body: payload,
  })
}

export function batchAccountsAction(payload: {
  action: 'enable' | 'disable'
  ids: string[]
}): Promise<BatchAccountsResult> {
  return apiCall<BatchAccountsResult>('/api/accounts/batch', {
    method: 'POST',
    body: payload,
  })
}

export function fetchRoutingSticky(model?: string, signal?: AbortSignal): Promise<StickyPayload> {
  const query = model?.trim() ? `?model=${encodeURIComponent(model.trim())}` : ''
  return apiCall<StickyPayload>(`/api/routing/sticky${query}`, { signal })
}

export function clearRoutingSticky(body: {
  id?: string
  model?: string
  all?: boolean
}): Promise<{ cleared: number; success: boolean }> {
  return apiCall('/api/routing/sticky/clear', { method: 'POST', body })
}

export function fetchRoutingErrors(signal?: AbortSignal): Promise<ErrorPolicyView> {
  return apiCall<ErrorPolicyView>('/api/routing/errors', { signal })
}

export function saveRoutingErrors(settings: ErrorSettings, revision: string): Promise<ErrorPolicyView> {
  return apiCall<ErrorPolicyView>('/api/routing/errors', {
    method: 'PUT',
    body: { settings, revision },
  })
}

export function fetchRoutingParallel(signal?: AbortSignal): Promise<ParallelPolicyView> {
  return apiCall<ParallelPolicyView>('/api/routing/parallel', { signal })
}

export function saveRoutingParallel(settings: ParallelSettings, revision: string): Promise<ParallelPolicyView> {
  return apiCall<ParallelPolicyView>('/api/routing/parallel', {
    method: 'PUT',
    body: { settings, revision },
  })
}

/* ─── 路由排序与草稿纯工具函数 ─────────────────────────────── */

export function normalizeRoutingModel(text: string): string {
  return text.trim().replace(/[A-Z]/g, ch => ch.toLowerCase())
}

export function workspaceAccountProvider(acc: RoutingWorkspaceAccount): string {
  return (acc.provider || 'other').trim() || 'other'
}

export function workspaceAccountName(acc: RoutingWorkspaceAccount): string {
  return (
    acc.name?.trim() ||
    acc.displayName?.trim() ||
    acc.nickname?.trim() ||
    acc.email?.trim() ||
    acc.id
  )
}

export function editableRoutingProfile(workspace: RoutingWorkspace): RouteProfile {
  const profile = structuredClone(workspace.profile)
  profile.providers = Array.isArray(profile.providers) ? profile.providers : []
  profile.disabledProviders = Array.isArray(profile.disabledProviders) ? profile.disabledProviders : []
  profile.excludedAccounts = Array.isArray(profile.excludedAccounts) ? profile.excludedAccounts : []
  profile.accountOrder = profile.accountOrder && typeof profile.accountOrder === 'object' ? profile.accountOrder : {}
  if (!workspace.model) {
    profile.strategy = workspace.settings.routingStrategy || 'order'
    profile.sticky = workspace.settings.routingSticky || 'auto'
    profile.priority = workspace.settings.routingPriority || 'sticky'
    profile.busyPolicy = workspace.settings.routingBusyPolicy || 'switch'
  }
  return profile
}

export function buildInitialModelProfile(workspace: RoutingWorkspace): RouteProfile {
  const profile = editableRoutingProfile(workspace)
  if (!profile.providerScope) profile.providerScope = 'all'
  if (profile.providerScope === 'selected') {
    profile.disabledProviders = profile.disabledProviders.filter(id => profile.providers.includes(id))
  }
  const knownIds = new Set(workspace.accounts.map(acc => acc.id))
  profile.excludedAccounts = profile.excludedAccounts.filter(id => knownIds.has(id))
  profile.accountOrderMode = { ...(profile.accountOrderMode || {}) }
  for (const provider of workspace.providers) {
    if (!profile.providers.includes(provider.id)) {
      profile.providers.push(provider.id)
      if (profile.providerScope === 'selected') profile.disabledProviders.push(provider.id)
    }
    profile.accountOrderMode[provider.id] = 'followGroup'
    if (!profile.accountOrder[provider.id]) {
      profile.accountOrder[provider.id] = workspace.accounts
        .filter(acc => workspaceAccountProvider(acc) === provider.id)
        .sort((left, right) => Number(left.priority ?? 0) - Number(right.priority ?? 0))
        .map(acc => acc.id)
    }
  }
  return profile
}

export function reorderIds(ids: string[], id: string, direction: -1 | 1): string[] {
  const next = [...ids]
  const from = next.indexOf(id)
  const to = from + direction
  if (from < 0 || to < 0 || to >= next.length) return next
  next.splice(from, 1)
  next.splice(to, 0, id)
  return next
}

export function moveIdToTop(ids: string[], id: string): string[] {
  const next = [...ids]
  const from = next.indexOf(id)
  if (from <= 0) return next
  next.splice(from, 1)
  next.unshift(id)
  return next
}

export function reorderTargetInList(list: string[], id: string, target: string, after: boolean): string[] {
  const next = [...list]
  const from = next.indexOf(id)
  if (from < 0 || id === target || !next.includes(target)) return next
  next.splice(from, 1)
  next.splice(next.indexOf(target) + (after ? 1 : 0), 0, id)
  return next
}

export function activeGroupSortRules(provider: string, sorting?: AccountSorting | null): AccountSortRule[] {
  const rules = sorting?.rules?.[provider] || []
  return rules.filter(rule => {
    if (!rule.on) return false
    if (rule.key === 'credit') {
      const state = sorting?.creditSortStates?.[provider]
      return state !== undefined ? state !== 'unsupported' : false
    }
    if (rule.key === 'balance') {
      const state = sorting?.balanceSortStates?.[provider]
      return state !== undefined ? state !== 'unsupported' : false
    }
    return true
  })
}

export function memberAccountScope(member: Pick<RouteMember, 'accountScope'>): RouteMemberAccountScope {
  return member.accountScope === 'all' ? 'all' : 'selected'
}

export function effectiveMemberAccountIds(
  member: Pick<RouteMember, 'provider' | 'accountScope' | 'accounts' | 'excludedAccounts' | 'accountOrderMode'>,
  accounts: RoutingWorkspaceAccount[],
  liveOrder?: string[],
): string[] {
  const providerAccountIds = accounts
    .filter(acc => workspaceAccountProvider(acc) === member.provider)
    .map(acc => acc.id)
  if (memberAccountScope(member) !== 'all') {
    if (member.accountOrderMode !== 'manual' && liveOrder?.length) {
      const rank = new Map(liveOrder.map((id, i) => [id, i]))
      return [...member.accounts].sort(
        (a, b) => (rank.get(a) ?? Number.MAX_SAFE_INTEGER) - (rank.get(b) ?? Number.MAX_SAFE_INTEGER),
      )
    }
    return [...member.accounts]
  }
  const excluded = new Set(member.excludedAccounts || [])
  const availableSet = new Set(providerAccountIds)
  const orderedGroupIds = liveOrder?.length
    ? [...liveOrder.filter(id => availableSet.has(id)), ...providerAccountIds.filter(id => !liveOrder.includes(id))]
    : providerAccountIds
  const allIncluded = orderedGroupIds.filter(id => !excluded.has(id))
  if (member.accountOrderMode === 'manual' && member.accounts.length) {
    const includedSet = new Set(allIncluded)
    const explicit = member.accounts.filter(id => includedSet.has(id))
    const explicitSet = new Set(explicit)
    return [...explicit, ...allIncluded.filter(id => !explicitSet.has(id))]
  }
  return allIncluded
}

export type RoutingSectionKey = 'active' | 'excluded' | 'disabled' | 'empty'

export function partitionRoutingSections<T>(
  items: T[],
  accounts: RoutingWorkspaceAccount[],
  providerOfItem: (item: T) => string,
  included: (item: T) => boolean,
): Record<RoutingSectionKey, T[]> {
  const counts = new Map<string, { total: number; enabled: number }>()
  for (const acc of accounts) {
    const id = workspaceAccountProvider(acc)
    const entry = counts.get(id) || { total: 0, enabled: 0 }
    entry.total += 1
    if (acc.enabled !== false) entry.enabled += 1
    counts.set(id, entry)
  }
  const sections: Record<RoutingSectionKey, T[]> = { active: [], excluded: [], disabled: [], empty: [] }
  for (const item of items) {
    const entry = counts.get(providerOfItem(item))
    const key: RoutingSectionKey = !entry?.total
      ? 'empty'
      : !entry.enabled
        ? 'disabled'
        : included(item)
          ? 'active'
          : 'excluded'
    sections[key].push(item)
  }
  return sections
}


/* ─── A2A-ROUTING-API-COMPAT：OEM 旧路由画面（RoutingGroupsSheet / RoutingModelRoutesSheet / routing-groups.ts）
   仍使用的旧类型名；与上游 v3.7.9 新类型（RoutingWorkspace 等）保持同一结构。 ─── */

export type RouteGroups = RouteGroupsPayload
export type RouteWorkspace = RoutingWorkspace
export type RouteWorkspaceAccount = RoutingWorkspaceAccount
export type RouteWorkspaceProvider = RoutingProviderRow
export type RouteWorkspaceSorting = AccountSorting
export type RoutePriority = 'sticky' | 'consumption'
export type RouteStrategy = 'order' | 'rotate' | 'provider'
export type RouteSticky = 'auto' | 'session' | 'turn' | 'off'
export type RouteProfileSavePayload = {
  model?: string | null
  profile?: RouteProfile | null
  revision?: string
  migrateGlobalAccounts?: string
}


export type RoutePreviewInput = {
  model: string
  group?: RouteGroup
  profile?: RouteProfile
  global?: boolean
  needs?: { tools?: boolean; images?: boolean; video?: boolean }
  failFirst?: boolean
}

export type RoutePreviewEntry = {
  id: string
  candidateId?: string
  memberId?: string | null
  model?: string | null
  name: string
  provider: string
  providerLabel?: string
  state?: string
  reason?: string
  resetAt?: number | null
  priority?: number
}

export type RoutePreview = {
  model: string
  customized?: boolean
  group?: RouteGroup | null
  preview?: boolean
  settings?: Record<string, unknown>
  queue: {
    strategy?: string
    sticky?: string
    priority?: string
    pickedId?: string
    ordered?: RoutePreviewEntry[]
    blocked?: RoutePreviewEntry[]
  }
}

export function previewRouting(payload: RoutePreviewInput): Promise<RoutePreview> {
  return apiCall<RoutePreview>('/api/routing/preview', { method: 'POST', body: payload })
}

/* ─── 请求回放 / 执行追踪（G-13） ─────────────────────────── */

export type RoutingReplayQuery = {
  model?: string
  offset?: number
  limit?: number
  status?: 'error' | 'sticky' | string
  includeCount?: boolean
}

export type RoutingReplayPage = {
  entries?: TraceRow[]
  matched?: number
  offset?: number
  limit?: number
  available?: boolean
}

export function fetchRoutingReplays(
  params: RoutingReplayQuery = {},
  signal?: AbortSignal,
): Promise<RoutingReplayPage> {
  const query = new URLSearchParams()
  if (params.model?.trim()) query.set('model', params.model.trim())
  if (params.offset) query.set('offset', String(params.offset))
  query.set('limit', String(params.limit || 30))
  if (params.status && params.status !== 'all') query.set('status', params.status)
  if (params.includeCount === false) query.set('includeCount', '0')
  return apiCall<RoutingReplayPage>(`/api/routing/replays?${query.toString()}`, { signal })
}

export type RoutingTraceQuery = {
  model?: string
  search?: string
  status?: 'error' | 'ok' | 'running' | 'switched' | 'sticky' | string
  offset?: number
  limit?: number
  start?: number
  end?: number
}

export function fetchRoutingTrace(
  params: RoutingTraceQuery = {},
  signal?: AbortSignal,
): Promise<RoutingReplayPage> {
  const query = new URLSearchParams()
  if (params.model?.trim()) query.set('model', params.model.trim())
  if (params.search?.trim()) query.set('search', params.search.trim())
  if (params.status && params.status !== 'all') query.set('status', params.status)
  if (params.offset) query.set('offset', String(params.offset))
  query.set('limit', String(params.limit || 30))
  if (params.start != null) query.set('start', String(params.start))
  if (params.end != null) query.set('end', String(params.end))
  return apiCall<RoutingReplayPage>(`/api/routing/trace?${query.toString()}`, { signal })
}

export function fetchRoutingTraceRequest(
  params: { id: string; ts?: number },
  signal?: AbortSignal,
): Promise<TraceRow> {
  const query = new URLSearchParams()
  query.set('id', params.id)
  if (params.ts != null) query.set('ts', String(params.ts))
  return apiCall<TraceRow>(`/api/routing/trace/request?${query.toString()}`, { signal })
}

/* 特殊请求路由：压缩上下文 / 标题生成 / 图片兼容 */

export type RouteModelOption = {
  id: string
  name?: string
  providerLabel?: string
  provider?: string
  kind?: string
}

export type CompactRoute = {
  client: string
  source: string
  target: string
  enabled: boolean
}

export type CompactConfig = {
  enabled: boolean
  rules: CompactRoute[]
}

export type CompactRoutesView = {
  config: CompactConfig
  revision: string
  clients: Array<{ id: string; label: string }>
  models: RouteModelOption[]
  maxRules: number
}

export type TitleRule = {
  enabled: boolean
  clients: string[]
  model: string
  fallback: 'original' | 'error'
}

export type TitleConfig = {
  enabled: boolean
  rules: TitleRule[]
}

export type TitleRoutesView = {
  config: TitleConfig
  revision: string
  clients: Array<{ id: string; label: string; supported: boolean }>
  models: RouteModelOption[]
}

export type VisionTarget = {
  provider: string
  model: string
  reasoning: string
}

export type VisionModelRef = {
  provider: string
  model: string
}

export type VisionRuleItem = {
  enabled: boolean
  models: VisionModelRef[]
  mode: 'assist' | 'reroute'
  source: 'shared' | 'custom'
  target: VisionTarget | null
  reuseResults: boolean
  preferCurrentRoute: boolean
  fallback: 'stop' | 'designated'
  targets: VisionTarget[]
}

export type VisionConfig = {
  enabled: boolean
  rules?: VisionRuleItem[]
  assist: {
    models: VisionModelRef[]
    source: 'shared' | 'custom'
    target: VisionTarget | null
    reuseResults: boolean
    sharedTarget?: VisionTarget | null
  }
  reroute: {
    models: VisionModelRef[]
    preferCurrentRoute: boolean
    fallback: 'stop' | 'designated'
    targets: VisionTarget[]
  }
  unknownCapability: 'try_original' | 'compat'
  timeoutSeconds: number
  mode?: string | null
  overrides?: Array<{ provider: string; model: string; mode: string }>
}

export type VisionModelChoice = {
  provider: string
  providerLabel: string
  model: string
  name: string
  enabled?: boolean
  capabilities?: { supportsImages?: boolean | null; [key: string]: unknown }
}

export type VisionView = {
  config: VisionConfig
  revision: string
  models: VisionModelChoice[]
  sharedTarget: VisionTarget | null
  maxTargets: number
  maxModels: number
  legacyExpanded?: boolean
}

export function fetchCompactRoutes(signal?: AbortSignal): Promise<CompactRoutesView> {
  return apiCall<CompactRoutesView>('/api/models/compact-routes', { signal })
}

export function saveCompactRoutes(config: CompactConfig, revision: string): Promise<CompactRoutesView> {
  return apiCall<CompactRoutesView>('/api/models/compact-routes', {
    method: 'PUT',
    body: { config, revision },
  })
}

export function fetchTitleRoutes(signal?: AbortSignal): Promise<TitleRoutesView> {
  return apiCall<TitleRoutesView>('/api/models/title-routes', { signal })
}

export function saveTitleRoutes(config: TitleConfig, revision: string): Promise<TitleRoutesView> {
  return apiCall<TitleRoutesView>('/api/models/title-routes', {
    method: 'PUT',
    body: { config, revision },
  })
}

export function fetchVisionCompatibility(signal?: AbortSignal): Promise<VisionView> {
  return apiCall<VisionView>('/api/vision-compatibility', { signal })
}

export function saveVisionCompatibility(config: Record<string, unknown>, revision: string): Promise<VisionView> {
  return apiCall<VisionView>('/api/vision-compatibility', {
    method: 'PUT',
    body: { config, revision },
  })
}
