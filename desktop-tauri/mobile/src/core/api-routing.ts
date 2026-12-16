import { apiCall } from './client'
import type { TraceRow } from './routing-exec'
import type { ErrorPolicyView, ErrorSettings } from '../../../ui-shared/routing-errors-types'
import type { ParallelPolicyView, ParallelSettings } from '../../../ui-shared/routing-parallel-types'

export type {
  ExecAccount,
  ExecCarrier,
  ExecSegment,
  ExecTiming,
  RouteConfigSnapshot,
  TraceAttempt,
  TraceCandidate,
  TraceRouteDecision,
  TraceRouteEntry,
  TraceRow,
} from './routing-exec'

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

/* ─── 路由分组 / 模型独立路由 / 特殊请求路由（G-14） ───────── */

export type RouteProviderScope = 'all' | 'selected'
export type RouteAccountOrderMode = 'followGroup' | 'manual'
export type RoutePriority = 'sticky' | 'consumption'
export type RouteStrategy = 'order' | 'rotate' | 'provider'
export type RouteSticky = 'auto' | 'session' | 'turn' | 'off'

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
}

export type RouteMember = {
  id: string
  provider: string
  model: string
  included: boolean
  accounts: string[]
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
  members: RouteMember[]
}

export type RouteModelChoice = {
  provider: string
  providerLabel: string
  model: string
  name: string
  accountCount: number
  enabled?: boolean
  capabilities?: {
    supportsToolCall?: boolean | null
    supportsImages?: boolean | null
    supportsVideo?: boolean | null
    supportsReasoning?: boolean | null
    maxInputTokens?: number | null
    maxOutputTokens?: number | null
  }
}

export type RouteGroups = {
  groups: Array<{ group: RouteGroup; revision: string }>
  newRevision: string
  catalog: RouteModelChoice[]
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

export type RouteWorkspaceAccount = {
  id: string
  provider?: string
  name?: string
  displayName?: string
  nickname?: string
  email?: string
  enabled?: boolean
  hasCredentials?: boolean
  priority?: number
  nameCustom?: boolean
  [key: string]: unknown
}

export type RouteWorkspaceProvider = {
  id: string
  label: string
  accountCount: number
  custom?: boolean
  available?: boolean
}

export type RouteWorkspaceSorting = {
  rules?: Record<string, unknown>
  accountOrder?: Record<string, string[]>
  providerOrder?: string[]
  updatedAt?: number
  [key: string]: unknown
}

export type RouteWorkspace = {
  model: string | null
  customized: boolean
  globalCustomized?: boolean
  globalAccountControl?: boolean
  configuredModels: string[]
  models: string[]
  modelLastUsed?: Record<string, number>
  profile: RouteProfile
  inheritedProfile?: RouteProfile
  providers: RouteWorkspaceProvider[]
  accounts: RouteWorkspaceAccount[]
  sorting?: RouteWorkspaceSorting | null
  queue?: Record<string, unknown>
  settings?: Record<string, unknown>
  globalSettings?: Record<string, unknown>
  revision?: string
  updatedAt?: number
  [key: string]: unknown
}

export function fetchRoutingGroups(signal?: AbortSignal): Promise<RouteGroups> {
  return apiCall<RouteGroups>('/api/routing/groups', { signal })
}

export function saveRoutingGroup(payload: {
  id: string
  group: RouteGroup | null
  revision: string
}): Promise<RouteGroups> {
  return apiCall<RouteGroups>('/api/routing/groups', { method: 'PUT', body: payload })
}

export function previewRouting(payload: RoutePreviewInput): Promise<RoutePreview> {
  return apiCall<RoutePreview>('/api/routing/preview', { method: 'POST', body: payload })
}

export function fetchRoutingWorkspace(model?: string, signal?: AbortSignal): Promise<RouteWorkspace> {
  const query = model?.trim() ? `?model=${encodeURIComponent(model.trim())}` : ''
  return apiCall<RouteWorkspace>(`/api/routing/workspace${query}`, { signal })
}

export type RouteProfileSavePayload =
  | { model: string | null; profile: RouteProfile | null; revision?: string }
  | { model: string; profile: null; revision?: string }

export function saveRoutingProfile(payload: RouteProfileSavePayload): Promise<RouteWorkspace> {
  return apiCall<RouteWorkspace>('/api/routing/profile', { method: 'PUT', body: payload })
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
