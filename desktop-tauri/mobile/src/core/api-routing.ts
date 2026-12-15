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
