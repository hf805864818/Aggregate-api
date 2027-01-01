import {
  ApiError,
  apiCall,
  authHeaders,
  refreshPanelAuth,
  refreshPanelAuthIfExpiring,
  resolveUrl,
} from './client'
import { markNetworkFailure, markNetworkSuccess } from './network'
import { t } from './i18n'
import { serverIdentity } from './servers'
import {
  AssistantStreamAccumulator,
  SseFrameBuffer,
  imageAssets,
  parseAssistantMessages,
  toWireMessages,
  type AssistantImageAsset,
  type AssistantStreamEvent,
  type AssistantTextFile,
  type ChatMessage,
  type ToolCallRecord,
  type ToolOutcome,
} from './assistant-chat'

export type {
  AssistantImageAsset,
  AssistantStreamEvent,
  AssistantTextFile,
  ChatMessage,
  ToolCallRecord,
  ToolOutcome,
}

/* ─── 对话（AI 助手） ────────────────────────────────────── */

export type AssistantConfig = {
  model?: string | null
  apiKeyId?: string | null
  reasoning?: string | null
  titleModel?: string | null
  titlePrompt?: string
  defaultTitlePrompt?: string
  mode?: 'confirm' | 'full'
  systemPromptEnabled?: boolean
  systemPrompt?: string
  tools?: Record<string, boolean>
}

export type AssistantSessionSummary = {
  id: string
  title: string
  model: string | null
  reasoning?: string | null
  createdAt: number
  updatedAt: number
  titleGenerated?: boolean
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
  const data = await apiCall<{ session: AssistantSessionDetail & { messages?: unknown } }>(
    `/api/assistant/sessions/${encodeURIComponent(id)}`,
  )
  const session = data?.session
  if (!session) throw new Error(t('会话响应不完整'))
  return { ...session, messages: parseAssistantMessages(session.messages) }
}

export async function saveAssistantSession(
  id: string,
  messages: ChatMessage[],
  model?: string | null,
  title?: string,
  reasoning?: string | null,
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
    body: {
      id,
      title: fallbackTitle,
      messages,
      model: model || null,
      reasoning: reasoning || null,
    },
  })
  return data.session
}

export async function deleteAssistantSession(id: string): Promise<void> {
  await apiCall(`/api/assistant/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export async function deleteAllAssistantSessions(): Promise<number> {
  const data = await apiCall<{ removed?: unknown }>('/api/assistant/sessions', { method: 'DELETE' })
  return Number(data?.removed) || 0
}

export async function summarizeAssistantSession(
  id: string,
  apiKey: string,
): Promise<AssistantSessionSummary> {
  const data = await apiCall<{ session?: AssistantSessionSummary }>(
    `/api/assistant/sessions/${encodeURIComponent(id)}/title`,
    { method: 'POST', apiKey },
  )
  if (!data?.session) throw new Error(t('会话响应不完整'))
  return data.session
}

export async function forkAssistantSession(id: string, messageId: string): Promise<AssistantSessionDetail> {
  const newId = `chat_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
  const data = await apiCall<{ session?: AssistantSessionDetail & { messages?: unknown } }>(
    `/api/assistant/sessions/${encodeURIComponent(id)}/fork`,
    { method: 'POST', body: { id: newId, messageId } },
  )
  const session = data?.session
  if (!session) throw new Error(t('会话响应不完整'))
  return { ...session, messages: parseAssistantMessages(session.messages) }
}

const INCOMPLETE_RESPONSE = () => t('模型响应未完整结束，请重试；未执行其中的工具调用。')

export async function streamAssistantChat(options: {
  apiKey: string
  messages: ChatMessage[]
  model?: string | null
  reasoning?: string | null
  tools?: Array<Record<string, unknown>>
  signal?: AbortSignal
  onDelta?: (delta: { content?: string; reasoning?: string }) => void
  onEvent?: (event: AssistantStreamEvent) => void
}): Promise<void> {
  const body: Record<string, unknown> = { messages: toWireMessages(options.messages) }
  if (options.model) body.model = options.model
  if (options.reasoning) body.reasoning = options.reasoning
  if (options.tools?.length) body.tools = options.tools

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

  const acc = new AssistantStreamAccumulator()
  const emit = (events: AssistantStreamEvent[]) => {
    for (const event of events) {
      if (event.type === 'delta') {
        options.onDelta?.({ content: event.content, reasoning: event.reasoning })
      }
      options.onEvent?.(event)
    }
  }

  if (response.headers.get('content-type')?.includes('application/json')) {
    const chunk = await response.json().catch(() => null)
    emit(acc.ingestCompletion(chunk, INCOMPLETE_RESPONSE()))
    return
  }

  const buffer = new SseFrameBuffer()
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let doneSeen = false
  const handleData = (data: string) => {
    if (data === '[DONE]') {
      acc.markDone()
      doneSeen = true
      return
    }
    let chunk: unknown
    try {
      chunk = JSON.parse(data)
    } catch {
      throw new Error(INCOMPLETE_RESPONSE())
    }
    emit(acc.ingestChunk(chunk, INCOMPLETE_RESPONSE()))
  }
  try {
    while (!doneSeen) {
      const { value, done } = await reader.read()
      if (options.signal?.aborted) throw new DOMException('Aborted', 'AbortError')
      if (done) {
        for (const frame of buffer.flush()) handleData(frame)
        break
      }
      const text = decoder.decode(value, { stream: true })
      for (const frame of buffer.push(text)) {
        if (doneSeen) break
        handleData(frame)
      }
    }
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
  emit(acc.complete(INCOMPLETE_RESPONSE()))
}

/* ─── 助手图片生成 / 编辑 ────────────────────────────────── */

export type AssistantImageRequest = {
  prompt: string
  model: string
  n?: number
  size?: string
  quality?: string
  output_format?: string
  images?: Array<{ image_url: string }>
}

async function callAssistantImages(
  operation: 'generations' | 'edits',
  options: {
    session: string
    request: AssistantImageRequest
    apiKey: string
    confirmed?: boolean
    signal?: AbortSignal
  },
): Promise<AssistantImageAsset[]> {
  const response = await apiCall<{ data?: unknown }>(`/api/assistant/images/${operation}`, {
    method: 'POST',
    body: {
      session: options.session,
      confirmed: options.confirmed !== false,
      request: options.request,
    },
    signal: options.signal,
    apiKey: options.apiKey,
  })
  const assets = imageAssets(response?.data)
  if (!assets.length) throw new Error(t('图片工具没有返回可显示的图片'))
  return assets
}

export function generateAssistantImages(options: {
  session: string
  request: AssistantImageRequest
  apiKey: string
  confirmed?: boolean
  signal?: AbortSignal
}): Promise<AssistantImageAsset[]> {
  return callAssistantImages('generations', options)
}

export function editAssistantImages(options: {
  session: string
  request: AssistantImageRequest
  apiKey: string
  confirmed?: boolean
  signal?: AbortSignal
}): Promise<AssistantImageAsset[]> {
  return callAssistantImages('edits', options)
}

export async function loadAssistantImage(id: string, signal?: AbortSignal): Promise<Blob> {
  const response = await fetch(resolveUrl(`/api/assistant/images/files/${encodeURIComponent(id)}`), {
    method: 'GET',
    headers: authHeaders({ Accept: 'image/*' }),
    signal,
  })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return response.blob()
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

export type ClearRequestsParams = {
  all?: boolean
  status?: string
  provider?: string
  model?: string
  start?: number
  end?: number
  clearRaw?: boolean
  clearRequests?: boolean
  clearReports?: boolean
}

export type ClearRequestsResult = {
  success?: boolean
  mode?: string
  deleted?: number
  raw?: number
  downstreamRaw?: number
  upstreamRaw?: number
  reportsCleared?: boolean
}

export function clearRequests(params: ClearRequestsParams = {}): Promise<ClearRequestsResult> {
  const query = new URLSearchParams()
  const clearRequestsFlag = params.clearRequests ?? true
  const clearRawFlag = (params.clearRaw ?? true) || clearRequestsFlag
  const status = params.status?.trim().toLowerCase()
  const validStatus = status === 'ok' || status === 'error' || status === 'running' ? status : ''
  const provider = params.provider?.trim() || ''
  const model = params.model?.trim() || ''
  const hasStart = typeof params.start === 'number' && Number.isFinite(params.start) && params.start > 0
  const hasEnd = typeof params.end === 'number' && Number.isFinite(params.end) && params.end > 0
  const hasFilter = Boolean(validStatus || provider || model || hasStart || hasEnd)
  const clearAll = params.all === true || !hasFilter
  const clearReportsFlag = clearAll ? (params.clearReports ?? false) : false

  query.set('clearRaw', clearRawFlag ? '1' : '0')
  query.set('clearRequests', clearRequestsFlag ? '1' : '0')
  query.set('clearReports', clearReportsFlag ? '1' : '0')
  if (clearAll) {
    query.set('all', '1')
  } else {
    if (validStatus) query.set('status', validStatus)
    if (provider) query.set('provider', provider)
    if (model) query.set('model', model)
    if (hasStart) query.set('start', String(params.start))
    if (hasEnd) query.set('end', String(params.end))
  }
  return apiCall<ClearRequestsResult>(`/api/stats/requests?${query.toString()}`, { method: 'DELETE' })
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
  grouped?: number
  lastId?: number
  byLevel?: Record<string, number>
  categories?: Record<string, string>
  debugEnabled?: boolean
}

/** 直接按查询串读取日志（与 `/api/logs?...` 同形，供 log-filters 的 buildLogQuery 使用）。 */
export function fetchLogsByQuery(query: string, signal?: AbortSignal): Promise<LogPage> {
  return apiCall<LogPage>(`/api/logs?${query}`, { signal })
}

export function fetchLogs(
  params: {
    level?: string
    category?: string
    keyword?: string
    start?: number
    end?: number
    limit?: number
    offset?: number
    aggregate?: boolean
    view?: 'important' | 'all' | 'debug'
  },
  signal?: AbortSignal,
): Promise<LogPage> {
  const query = new URLSearchParams()
  query.set('limit', String(params.limit || 60))
  if (params.offset) query.set('offset', String(params.offset))
  if (params.level && params.level !== 'all') query.set('level', params.level)
  if (params.category) query.set('category', params.category)
  if (params.keyword?.trim()) query.set('keyword', params.keyword.trim())
  if (typeof params.start === 'number' && Number.isFinite(params.start)) query.set('start', String(params.start))
  if (typeof params.end === 'number' && Number.isFinite(params.end)) query.set('end', String(params.end))
  if (params.aggregate) query.set('aggregate', '1')
  if (params.view) query.set('view', params.view)
  return apiCall<LogPage>(`/api/logs?${query.toString()}`, { signal })
}

export type ClearLogsParams = {
  level?: string
  keyword?: string
  all?: boolean
}

export type ClearLogsResult = {
  removed?: number
  total?: number
}

export function clearLogs(params: ClearLogsParams = {}): Promise<ClearLogsResult> {
  const query = new URLSearchParams()
  const rawLevel = params.level?.trim().toLowerCase() || ''
  const activeLevel =
    rawLevel === 'info' || rawLevel === 'warn' || rawLevel === 'error' ? rawLevel : ''
  const keyword = params.keyword?.trim() || ''
  const hasFilter = Boolean(activeLevel || keyword)
  const clearAll = params.all === true || !hasFilter

  if (clearAll) {
    query.set('all', '1')
  } else {
    if (activeLevel) query.set('level', activeLevel)
    if (keyword) query.set('keyword', keyword)
  }
  return apiCall<ClearLogsResult>(`/api/logs?${query.toString()}`, { method: 'DELETE' })
}

/** A2A-MOBILE-CLEARLOGS-QUERY: 按 OEM 日志筛选（level / keyword / 起止时间）清空；无筛选时带 all=1 全清。 */
export function clearLogsWithQuery(query: string): Promise<ClearLogsResult> {
  return apiCall<ClearLogsResult>(`/api/logs${query ? `?${query}` : ''}`, { method: 'DELETE' })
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
  quotaApiEnabled: boolean
}

export async function fetchForwardingBundle(signal?: AbortSignal): Promise<ForwardingBundle> {
  const [ac, retry, timeouts, san, priv, ka, dev, rc, cors, quotaApi] = await Promise.all([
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
    apiCall<{ quotaApiEnabled?: boolean }>('/api/quota', { signal }).catch(() => ({})),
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
    quotaApiEnabled: Boolean((quotaApi as { quotaApiEnabled?: boolean }).quotaApiEnabled),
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

/* ─── 网关细项：排队 / 心跳保活 / 图片压缩 / models.dev / 网页工具 ── */

export type QueueSettings = {
  queueMaxWaits?: number
  queueWaitSeconds?: number
}

export function fetchQueueSettings(signal?: AbortSignal): Promise<QueueSettings> {
  return apiCall<QueueSettings>('/api/queue', { signal })
}

export function saveQueueSettings(patch: {
  queueMaxWaits?: number
  queueWaitSeconds?: number
}): Promise<QueueSettings> {
  return apiCall<QueueSettings>('/api/queue', { method: 'PUT', body: patch })
}

export type StreamKeepaliveState = {
  enabled: boolean
  seconds: number
  saved?: boolean
  defaultSeconds?: number
  minSeconds?: number
  maxSeconds?: number
}

export function fetchStreamKeepalive(signal?: AbortSignal): Promise<StreamKeepaliveState> {
  return apiCall<StreamKeepaliveState>('/api/stream-keepalive', { signal })
}

export function saveStreamKeepalive(patch: {
  enabled?: boolean
  seconds?: number
}): Promise<StreamKeepaliveState> {
  return apiCall<StreamKeepaliveState>('/api/stream-keepalive', { method: 'PUT', body: patch })
}

export type ImageCompressSettings = {
  imageCompressEnabled: boolean
  imageCompressMaxEdge: number
  imageCompressQuality: number
  imageCompressThresholdKb: number
}

export function fetchImageCompress(signal?: AbortSignal): Promise<ImageCompressSettings> {
  return apiCall<ImageCompressSettings>('/api/image-compress', { signal })
}

export function saveImageCompress(
  patch: Partial<ImageCompressSettings>,
): Promise<ImageCompressSettings> {
  return apiCall<ImageCompressSettings>('/api/image-compress', { method: 'PUT', body: patch })
}

export type ModelsMetadataState = {
  modelsDevEnabled: boolean
  source?: string
  updatedAt?: number
  count?: number
}

export type ModelsMetadataRefreshResponse = {
  result?: { status?: string; message?: string; count?: number; refreshedAt?: number }
  status?: ModelsMetadataState
}

export function fetchModelsMetadata(signal?: AbortSignal): Promise<ModelsMetadataState> {
  return apiCall<ModelsMetadataState>('/api/models/metadata', { signal })
}

export function saveModelsMetadata(enabled: boolean): Promise<ModelsMetadataState> {
  return apiCall<ModelsMetadataState>('/api/models/metadata', {
    method: 'PUT',
    body: { modelsDevEnabled: enabled },
  })
}

export function refreshModelsMetadata(): Promise<ModelsMetadataRefreshResponse> {
  return apiCall<ModelsMetadataRefreshResponse>('/api/models/metadata/refresh', { method: 'POST' })
}

export type WebToolProvider = {
  id: string
  label: string
  models: unknown[]
}

export type WebToolEmulationSettings = {
  enabled: boolean
  providers: WebToolProvider[]
}

export function fetchWebToolEmulation(signal?: AbortSignal): Promise<WebToolEmulationSettings> {
  return apiCall<WebToolEmulationSettings>('/api/web-tool-emulation', { signal })
}

export function saveWebToolEmulation(enabled: boolean): Promise<WebToolEmulationSettings> {
  return apiCall<WebToolEmulationSettings>('/api/web-tool-emulation', {
    method: 'PUT',
    body: { enabled },
  })
}

export function saveCompatSwitch(
  kind: 'sanitize' | 'privacy' | 'keepalive-strip' | 'developer-role-compat' | 'reasoning-collapse' | 'cors' | 'quota-api',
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
    'quota-api': { path: '/api/quota', body: { quotaApiEnabled: enabled } },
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

export type DebugModeLevel = 'off' | 'errors_only' | 'all'

export function fetchDebugMode(
  signal?: AbortSignal,
): Promise<{ debugMode?: boolean; mode?: DebugModeLevel }> {
  return apiCall('/api/debug', { signal })
}

export function saveDebugMode(
  mode: DebugModeLevel | boolean,
): Promise<{ debugMode?: boolean; mode?: DebugModeLevel }> {
  return apiCall('/api/debug', {
    method: 'PUT',
    body: typeof mode === 'string' ? { mode } : { debugMode: mode },
  })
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
