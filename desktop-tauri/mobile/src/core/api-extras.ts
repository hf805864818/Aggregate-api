import {
  ApiError,
  apiCall,
  authHeaders,
  refreshPanelAuth,
  refreshPanelAuthIfExpiring,
  resolveUrl,
} from './client'
import { markNetworkFailure, markNetworkSuccess } from './network'
import { serverIdentity } from './servers'

/* ─── 对话（AI 助手） ────────────────────────────────────── */

export type ToolCallRecord = {
  id: string
  name: string
  arguments: string
}

export type ChatMessage = {
  id: string
  role: 'user' | 'assistant' | 'tool'
  content: string
  reasoning?: string
  toolCalls?: ToolCallRecord[]
  toolCallId?: string
  createdAt?: number
}

export type AssistantConfig = {
  model?: string | null
  apiKeyId?: string | null
  reasoning?: string | null
  mode?: 'confirm' | 'full'
  systemPromptEnabled?: boolean
  systemPrompt?: string
  tools?: Record<string, boolean>
}

export type AssistantSessionSummary = {
  id: string
  title: string
  model: string | null
  createdAt: number
  updatedAt: number
}

export type AssistantSessionDetail = AssistantSessionSummary & {
  messages: ChatMessage[]
}

export async function fetchAssistantConfig(signal?: AbortSignal): Promise<AssistantConfig> {
  const payload = await apiCall<{ config?: AssistantConfig }>('/api/assistant/config', { signal })
  return payload?.config || {}
}

export async function saveAssistantConfig(patch: Partial<AssistantConfig>): Promise<AssistantConfig> {
  const current = await fetchAssistantConfig().catch(() => ({}))
  const merged = { ...current, ...patch }
  const payload = await apiCall<{ config?: AssistantConfig }>('/api/assistant/config', {
    method: 'PUT',
    body: { config: merged },
  })
  return payload?.config || merged
}

export async function listAssistantSessions(signal?: AbortSignal): Promise<AssistantSessionSummary[]> {
  const data = await apiCall<{ sessions?: AssistantSessionSummary[] }>('/api/assistant/sessions', {
    signal,
  })
  return data?.sessions || []
}

export async function getAssistantSession(id: string): Promise<AssistantSessionDetail> {
  const data = await apiCall<{ session: AssistantSessionDetail }>(
    `/api/assistant/sessions/${encodeURIComponent(id)}`,
  )
  return data.session
}

export async function saveAssistantSession(
  id: string,
  messages: ChatMessage[],
  model?: string | null,
  title?: string,
): Promise<AssistantSessionSummary> {
  const fallbackTitle =
    title ||
    messages
      .find(m => m.role === 'user')
      ?.content?.trim()
      .slice(0, 32) ||
    '新对话'
  const data = await apiCall<{ session: AssistantSessionSummary }>('/api/assistant/sessions', {
    method: 'POST',
    body: { id, title: fallbackTitle, messages, model: model || null },
  })
  return data.session
}

export async function deleteAssistantSession(id: string): Promise<void> {
  await apiCall(`/api/assistant/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export async function streamAssistantChat(options: {
  apiKey: string
  messages: ChatMessage[]
  model?: string | null
  reasoning?: string | null
  signal?: AbortSignal
  onDelta: (delta: { content?: string; reasoning?: string }) => void
}): Promise<void> {
  const wireMessages = options.messages.map(m => ({
    role: m.role,
    content: m.content || '',
  }))
  const body: Record<string, unknown> = { messages: wireMessages }
  if (options.model) body.model = options.model
  if (options.reasoning) body.reasoning = options.reasoning

  const identity = serverIdentity()
  const target = resolveUrl('/api/assistant/chat')
  const send = async (): Promise<Response> => {
    if (serverIdentity() !== identity) throw new DOMException('服务器已切换', 'AbortError')
    const headers: Record<string, string> = {
      ...authHeaders(),
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    }
    if (options.apiKey) {
      headers['x-api-key'] = options.apiKey
      headers.Authorization = `Bearer ${options.apiKey}`
    }
    try {
      const resp = await fetch(target, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: options.signal,
      })
      if (resp.status !== 502 && resp.status !== 503 && resp.status !== 504) {
        markNetworkSuccess(identity)
      }
      return resp
    } catch (error) {
      if (!options.signal?.aborted && !(error instanceof DOMException && error.name === 'AbortError')) {
        markNetworkFailure(error instanceof Error ? error.message : String(error), identity)
      }
      throw error
    }
  }

  await refreshPanelAuthIfExpiring()
  let response = await send()
  if (response.status === 401 && (await refreshPanelAuth())) {
    response = await send()
  }

  if (!response.ok || !response.body) {
    const text = await response.text().catch(() => '')
    let message = text.trim()
    let parsedJson = false
    try {
      const parsed = JSON.parse(text)
      parsedJson = true
      message = String(parsed?.error?.message || parsed?.error || message)
    } catch {
      /* ignore */
    }
    if (!parsedJson && (response.status === 502 || response.status === 503 || response.status === 504)) {
      markNetworkFailure(`HTTP ${response.status}`, identity)
    }
    throw new ApiError(message || `HTTP ${response.status}`, response.status)
  }

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''

  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const lines = buffer.split(/\r?\n/)
    buffer = lines.pop() || ''
    for (const rawLine of lines) {
      const line = rawLine.trim()
      if (!line.startsWith('data:')) continue
      const dataText = line.slice(5).trim()
      if (!dataText || dataText === '[DONE]') continue
      try {
        const chunk = JSON.parse(dataText) as {
          error?: { message?: string } | string
          choices?: Array<{
            delta?: {
              content?: string
              reasoning_content?: string
              reasoning?: string
            }
          }>
        }
        if (chunk.error) {
          const errMsg =
            typeof chunk.error === 'string'
              ? chunk.error
              : chunk.error.message || '上游流式返回错误'
          throw new ApiError(errMsg, 500)
        }
        const delta = chunk.choices?.[0]?.delta
        if (delta) {
          const content = typeof delta.content === 'string' ? delta.content : undefined
          const reasoning =
            typeof delta.reasoning_content === 'string'
              ? delta.reasoning_content
              : typeof delta.reasoning === 'string'
                ? delta.reasoning
                : undefined
          if (content || reasoning) {
            options.onDelta({ content, reasoning })
          }
        }
      } catch (err) {
        if (err instanceof ApiError) throw err
      }
    }
  }
}

/* ─── 请求日志与运行日志 ─────────────────────────────────── */

export type RequestRow = {
  rowId?: number
  ts?: number
  id?: string
  model?: string
  clientModel?: string
  upstreamModel?: string
  clientProtocol?: string
  upstreamProtocol?: string
  accountId?: string
  accountName?: string
  provider?: string
  providerLabel?: string
  status?: number
  durationMs?: number
  firstResponseMs?: number | null
  isStream?: boolean | null
  attempts?: number
  internalRetries?: number
  error?: string | null
  promptTokens?: number
  completionTokens?: number
  totalTokens?: number
  cacheReadTokens?: number
  cacheCreationTokens?: number
  cacheCreation1hTokens?: number
  costUsd?: number | null
  costPriced?: boolean
  priceSource?: 'custom' | 'provider_wildcard' | 'model_wildcard' | 'official' | 'same_as' | null
  credit?: number | null
  client?: string
  clientLabel?: string
  clientIp?: string
  apiKeyId?: string
  apiKeyName?: string
  apiKeySource?: string
  origin?: string
  deviceId?: string
  deviceName?: string
  phase?: string
  phaseStartedAt?: number | null
  phaseElapsedMs?: number | null
  isTest?: boolean
  detailsLoaded?: boolean
  hasRoute?: boolean
  route?: unknown
  downstreamRequestId?: string
  upstreamRequestId?: string
  clientReasoning?: string
  upstreamReasoning?: string
  reasoningTokens?: number
  decodeTokens?: number | null
  decodeMs?: number | null
  decodeStatus?: string
  hasSensitiveHits?: boolean
  sensitiveHitCount?: number
  hasPrivacyHits?: boolean
  privacyHitCount?: number
  privacyAction?: string
  hasClientEvidence?: boolean
  clientUserAgent?: string
  sensitiveHits?: Array<{ word?: string; count?: number }>
  privacyHits?: Array<{ kind?: string; count?: number; action?: string; restored?: number }>
  attemptDetails?: RequestAttemptDetail[]
  localDirect?: Record<string, unknown>
}

export type RequestAttemptDetail = {
  provider?: string
  providerLabel?: string
  account?: string
  accountId?: string
  candidateId?: string
  memberId?: string
  model?: string
  reasoning?: string
  reason?: string
  stickyHit?: boolean
  startedAt?: number | null
  responseAt?: number | null
  finishedAt?: number | null
  status?: number | string | null
  error?: string | null
  retries?: Array<{ reason?: string; status?: number | null; delayMs?: number }>
  notice?: string | null
  bodyBytes?: number | null
  errorPolicy?: unknown
  parallelBatch?: string
  parallelOutcome?: string
  proxyMode?: string
  proxyLabel?: string
  proxyAddr?: string
}

export type RequestSummary = {
  total?: number
  completed?: number
  ok?: number
  failed?: number
  running?: number
  stream?: number
  nonStream?: number
  retried?: number
  sensitive?: number
  privacy?: number
  costUsd?: number | null
}

export type RequestPage = {
  entries?: RequestRow[]
  total?: number
  matched?: number
  running?: number
  summary?: RequestSummary | null
  requestLogEnabled?: boolean
  currency?: 'usd' | 'cny'
  exchangeRate?: number
}

export type RequestFilterOptions = {
  models?: string[]
  providers?: Array<{ id?: string; label?: string }>
  clients?: Array<{ value?: string; label?: string }>
  apiKeys?: Array<{ value?: string; label?: string }>
}

export function fetchRequestFilters(signal?: AbortSignal): Promise<RequestFilterOptions> {
  return apiCall<RequestFilterOptions>('/api/stats/requests/filters', { signal })
}

export function fetchRequests(
  params: {
    offset?: number
    limit?: number
    status?: 'ok' | 'error' | 'running'
    stream?: 'stream' | 'non_stream'
    event?: 'retry' | 'sensitive' | 'privacy'
    origin?: 'gateway' | 'local_direct'
    model?: string
    provider?: string
    client?: string
    clientIp?: string
    apiKey?: string
    start?: number
    end?: number
    startDate?: string
    endDate?: string
    productionOnly?: boolean
    completedOnly?: boolean
    summary?: '0' | 'facets' | 'full'
  },
  signal?: AbortSignal,
): Promise<RequestPage> {
  const query = new URLSearchParams()
  query.set('limit', String(params.limit || 50))
  query.set('view', 'list')
  query.set('summary', params.summary || 'facets')
  if (params.offset) query.set('offset', String(params.offset))
  if (params.status) query.set('status', params.status)
  if (params.stream) query.set('stream', params.stream)
  if (params.event) query.set('event', params.event)
  if (params.origin) query.set('origin', params.origin)
  if (params.model) query.set('model', params.model)
  if (params.provider) query.set('provider', params.provider)
  if (params.client !== undefined) query.set('client', params.client)
  if (params.clientIp) query.set('clientIp', params.clientIp)
  if (params.apiKey) query.set('apiKey', params.apiKey)
  if (params.start) query.set('start', String(params.start))
  if (params.end) query.set('end', String(params.end))
  if (params.startDate) query.set('startDate', params.startDate)
  if (params.endDate) query.set('endDate', params.endDate)
  if (params.productionOnly) query.set('productionOnly', '1')
  if (params.completedOnly) query.set('completedOnly', '1')
  return apiCall<RequestPage>(`/api/stats/requests?${query.toString()}`, { signal })
}

/** 以 buildRequestListParams 产出的查询串直接拉取列表（与清理预览共用筛选口径）。 */
export function fetchRequestsQuery(
  query: URLSearchParams | string,
  signal?: AbortSignal,
): Promise<RequestPage> {
  const qs = typeof query === 'string' ? query : query.toString()
  return apiCall<RequestPage>(`/api/stats/requests${qs ? `?${qs}` : ''}`, { signal })
}

export function fetchRequestDetail(
  params: { rowId?: number; id?: string; ts?: number },
  signal?: AbortSignal,
): Promise<RequestRow> {
  const query = new URLSearchParams()
  if (params.rowId) query.set('rowId', String(params.rowId))
  if (params.id) query.set('id', params.id)
  if (params.ts) query.set('ts', String(params.ts))
  return apiCall<RequestRow>(`/api/stats/requests/detail?${query.toString()}`, { signal })
}

export function clearRequests(mode: 'raw' | 'all' = 'all'): Promise<unknown> {
  return apiCall(`/api/stats/requests?mode=${mode}`, { method: 'DELETE' })
}

export type RequestClearPreview = {
  all?: number
  raw?: number
  downstreamRaw?: number | null
  upstreamRaw?: number | null
  reportDays?: number
  reportTokens?: number
  creditRows?: number
  dbBytes?: number
  vacuumRunning?: boolean
}

export type RequestRawBodies = {
  id?: string
  requestBody?: string
  responseBody?: string
  truncated?: boolean
  remoteLocalOnly?: boolean
  remoteClientPreview?: boolean
  message?: string
  [key: string]: unknown
}

export type DebugTrafficPayload = {
  id?: string
  ts?: number
  url?: string
  provider?: string
  requestHeaders?: unknown
  requestBody?: unknown
  status?: number | null
  responseHeaders?: unknown
  responseBody?: unknown
  truncated?: boolean
}

/** GET /api/stats/requests/raw?id=&rowId= —— 下游请求/响应正文。 */
export function fetchRequestRaw(
  params: { id: string; rowId?: number; clientDeviceId?: string },
  signal?: AbortSignal,
): Promise<RequestRawBodies> {
  const query = new URLSearchParams()
  query.set('id', params.id)
  if (params.rowId) query.set('rowId', String(params.rowId))
  if (params.clientDeviceId) query.set('clientDeviceId', params.clientDeviceId)
  return apiCall<RequestRawBodies>(`/api/stats/requests/raw?${query.toString()}`, { signal, quiet: true })
}

/** GET /api/debug/traffic?id= —— 上游原始报文（头/体/状态，凭据字段服务端已脱敏）。 */
export function fetchDebugTraffic(id: string, signal?: AbortSignal): Promise<DebugTrafficPayload> {
  const query = new URLSearchParams()
  query.set('id', id)
  return apiCall<DebugTrafficPayload>(`/api/debug/traffic?${query.toString()}`, { signal, quiet: true })
}

/** GET /api/stats/requests/clear-preview —— 清理弹窗预览统计（与 DELETE 共用筛选口径）。 */
export function fetchClearPreview(
  params: URLSearchParams | string,
  signal?: AbortSignal,
): Promise<RequestClearPreview> {
  const query = typeof params === 'string' ? params : params.toString()
  return apiCall<RequestClearPreview>(`/api/stats/requests/clear-preview${query ? `?${query}` : ''}`, { signal })
}

/** DELETE /api/stats/requests?<flags + filter|all=1> —— 按清理弹窗选择执行清理。 */
export function clearRequestsWithQuery(query: string): Promise<{
  success?: boolean
  mode?: string
  deleted?: number
  raw?: number
  downstreamRaw?: number
  upstreamRaw?: number
  reportsCleared?: boolean
}> {
  return apiCall(`/api/stats/requests${query ? `?${query}` : ''}`, { method: 'DELETE' })
}

/** POST /api/stats/requests/terminate?id= —— 手动终止一条在途请求。 */
export function terminateRequest(id: string): Promise<{ success?: boolean; terminated?: boolean }> {
  const query = new URLSearchParams()
  query.set('id', id)
  return apiCall(`/api/stats/requests/terminate?${query.toString()}`, { method: 'POST', body: {} })
}

export type LogEntry = {
  id?: number
  ts?: number
  level?: string
  category?: string
  message?: string
  data?: Record<string, unknown> | null
  provider?: string
  accountId?: string
  model?: string
  details?: unknown
}

export type LogPage = {
  entries?: LogEntry[]
  total?: number
  matched?: number
}

export function fetchLogs(
  params: { level?: string; keyword?: string; limit?: number },
  signal?: AbortSignal,
): Promise<LogPage> {
  const query = new URLSearchParams()
  query.set('limit', String(params.limit || 60))
  if (params.level && params.level !== 'all') query.set('level', params.level)
  if (params.keyword?.trim()) query.set('keyword', params.keyword.trim())
  return apiCall<LogPage>(`/api/logs?${query.toString()}`, { signal })
}

export function clearLogs(): Promise<unknown> {
  return apiCall('/api/logs', { method: 'DELETE' })
}

/* ─── 转发参数、存储、调试、密码 ─────────────────────────── */

export type ForwardingBundle = {
  autoContinue: { autoContinue?: boolean; autoContinueMaxRounds?: number }
  retry: {
    retryCount?: number
    retryCrossProviderCount?: number
    retryIntervalSeconds?: number
  }
  timeouts: {
    connectTimeoutSeconds?: number
    headersTimeoutSeconds?: number
    streamIdleTimeoutSeconds?: number
    bodyTimeoutSeconds?: number
  }
  sanitize: boolean
  privacyEnabled: boolean
  privacyEphemeral: boolean
  privacyRevision: string
  keepaliveStrip: boolean
  developerRoleCompat: boolean
  reasoningCollapse: boolean
  corsEnabled: boolean
}

export async function fetchForwardingBundle(signal?: AbortSignal): Promise<ForwardingBundle> {
  const [ac, retry, timeouts, san, priv, ka, dev, rc, cors] = await Promise.all([
    apiCall<{ autoContinue?: boolean; autoContinueMaxRounds?: number }>('/api/auto-continue', {
      signal,
    }).catch(() => ({})),
    apiCall<{
      retryCount?: number
      retryCrossProviderCount?: number
      retryIntervalSeconds?: number
    }>('/api/retry', { signal }).catch(() => ({})),
    apiCall<{
      connectTimeoutSeconds?: number
      headersTimeoutSeconds?: number
      streamIdleTimeoutSeconds?: number
      bodyTimeoutSeconds?: number
    }>('/api/timeouts', { signal }).catch(() => ({})),
    apiCall<{ sanitizeBlacklistFingerprints?: boolean }>('/api/sanitize', { signal }).catch(
      () => ({}),
    ),
    apiCall<{ enabled?: boolean; ephemeralPlaceholders?: boolean; revision?: string }>('/api/privacy', { signal }).catch(
      () => ({}),
    ),
    apiCall<{ stripNewlineKeepalive?: boolean }>('/api/keepalive-strip', { signal }).catch(
      () => ({}),
    ),
    apiCall<{ developerRoleCompat?: boolean }>('/api/developer-role-compat', { signal }).catch(
      () => ({}),
    ),
    apiCall<{ thirdPartyReasoningCollapse?: boolean }>('/api/reasoning-collapse', { signal }).catch(
      () => ({}),
    ),
    apiCall<{ corsEnabled?: boolean }>('/api/cors', { signal }).catch(() => ({})),
  ])
  return {
    autoContinue: ac,
    retry,
    timeouts,
    sanitize: Boolean((san as { sanitizeBlacklistFingerprints?: boolean }).sanitizeBlacklistFingerprints),
    privacyEnabled: Boolean((priv as { enabled?: boolean }).enabled),
    privacyEphemeral: Boolean((priv as { ephemeralPlaceholders?: boolean }).ephemeralPlaceholders),
    privacyRevision: typeof (priv as { revision?: unknown }).revision === 'string'
      ? String((priv as { revision?: string }).revision)
      : '',
    keepaliveStrip: Boolean((ka as { stripNewlineKeepalive?: boolean }).stripNewlineKeepalive),
    developerRoleCompat: Boolean((dev as { developerRoleCompat?: boolean }).developerRoleCompat),
    reasoningCollapse: Boolean(
      (rc as { thirdPartyReasoningCollapse?: boolean }).thirdPartyReasoningCollapse,
    ),
    corsEnabled: Boolean((cors as { corsEnabled?: boolean }).corsEnabled),
  }
}

export function saveAutoContinue(patch: {
  autoContinue?: boolean
  autoContinueMaxRounds?: number
}): Promise<unknown> {
  return apiCall('/api/auto-continue', { method: 'PUT', body: patch })
}

export function saveRetrySettings(patch: {
  retryCount?: number
  retryCrossProviderCount?: number
  retryIntervalSeconds?: number
}): Promise<unknown> {
  return apiCall('/api/retry', { method: 'PUT', body: patch })
}

export function saveTimeoutSettings(patch: {
  connectTimeoutSeconds?: number
  headersTimeoutSeconds?: number
  streamIdleTimeoutSeconds?: number
  bodyTimeoutSeconds?: number
}): Promise<unknown> {
  return apiCall('/api/timeouts', { method: 'PUT', body: patch })
}

export function saveCompatSwitch(
  kind: 'sanitize' | 'privacy' | 'keepalive-strip' | 'developer-role-compat' | 'reasoning-collapse' | 'cors',
  enabled: boolean,
): Promise<unknown> {
  const map: Record<typeof kind, { path: string; body: Record<string, boolean> }> = {
    sanitize: { path: '/api/sanitize', body: { sanitizeBlacklistFingerprints: enabled } },
    privacy: { path: '/api/privacy', body: { enabled } },
    'keepalive-strip': { path: '/api/keepalive-strip', body: { stripNewlineKeepalive: enabled } },
    'developer-role-compat': {
      path: '/api/developer-role-compat',
      body: { developerRoleCompat: enabled },
    },
    'reasoning-collapse': {
      path: '/api/reasoning-collapse',
      body: { thirdPartyReasoningCollapse: enabled },
    },
    cors: { path: '/api/cors', body: { corsEnabled: enabled } },
  }
  const target = map[kind]
  return apiCall(target.path, { method: 'PUT', body: target.body })
}

export function savePrivacyQuickSettings(patch: {
  enabled?: boolean
  ephemeralPlaceholders?: boolean
  revision?: string
}): Promise<{ enabled?: boolean; ephemeralPlaceholders?: boolean; revision?: string }> {
  return apiCall('/api/privacy', { method: 'PUT', body: patch })
}

export function fetchDebugMode(signal?: AbortSignal): Promise<{ debugMode?: boolean }> {
  return apiCall('/api/debug', { signal })
}

export function saveDebugMode(enabled: boolean): Promise<{ debugMode?: boolean }> {
  return apiCall('/api/debug', { method: 'PUT', body: { debugMode: enabled } })
}

export type StorageSummary = {
  configDir?: string
  database?: {
    file?: string
    bytes?: number
    available?: boolean
    accounts?: number
    logs?: number
    requests?: number
    /** 按天聚合报表覆盖的天数（GET /api/storage，S-12） */
    dailyDays?: number
    /** 上游调试报文条数（与 debug 同值，服务端保留兼容字段 debug） */
    upstreamRaw?: number
    /** 下游正文明细条数 */
    downstreamRaw?: number
    /** 兼容字段：与 upstreamRaw 同值 */
    debug?: number
  }
}

export function fetchStorageInfo(signal?: AbortSignal): Promise<StorageSummary> {
  return apiCall<StorageSummary>('/api/storage', { signal })
}

export function compactRequestsDb(): Promise<unknown> {
  return apiCall('/api/stats/requests/compact', { method: 'POST' })
}

export function changePanelPassword(
  oldPassword: string,
  newPassword: string,
): Promise<{ changed?: boolean }> {
  return apiCall('/api/panel/change-password', { method: 'POST', body: { oldPassword, newPassword } })
}

export function fetchUsageSchedule(
  signal?: AbortSignal,
): Promise<import('../../../ui-shared/usage-query-settings').UsageScheduleSettings> {
  return apiCall('/api/usage-schedule', { signal })
}

export function saveUsageSchedule(
  patch: Partial<import('../../../ui-shared/usage-query-settings').UsageScheduleSettings>,
): Promise<import('../../../ui-shared/usage-query-settings').UsageScheduleSettings> {
  return apiCall('/api/usage-schedule', { method: 'PUT', body: patch })
}
