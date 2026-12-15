/**
 * 手机端请求日志增强（G-06 + N-13）的纯逻辑层。
 *
 * 对齐桌面端 `ui-islands/src/islands/requests/*` 的口径：
 *   - 来源筛选字段（source-filters.tsx）：client / clientIp / provider / model / apiKey / origin / event；
 *   - 阶段展示（request-phase.ts）：phase / phaseStartedAt / phaseElapsedMs；
 *   - 耗时拆解（request-timing-waterfall.tsx）与速度（request-speed.ts）；
 *   - 清理查询（request-clear-modal.tsx）与原文分段（request-detail-guard.tsx）。
 *
 * 这里不依赖 React / 网络，Node 直接可测；中文文案是字典键，由 i18n scan 归入 requests 域。
 */
import { t } from './i18n'

export const ALL_CLIENTS = '__all_clients__'
export const UNKNOWN_CLIENT = '__unknown_client__'
export const UNKNOWN_IP = '__unknown__'
export const REQUEST_PAGE_SIZES = [50, 100, 200] as const

export type RequestStatusTab = 'all' | 'ok' | 'error' | 'running'
export type RequestRange = 'today' | 'yesterday' | '7' | '30' | 'month' | 'all' | 'custom'
export type RequestStreamFilter = '' | 'stream' | 'non_stream'
export type RequestEventFilter = '' | 'retry' | 'sensitive' | 'privacy'
export type RequestOriginFilter = '' | 'gateway' | 'local_direct'

export type RequestFilters = {
  status: '' | 'ok' | 'error'
  stream: RequestStreamFilter
  event: RequestEventFilter
  origin: RequestOriginFilter
  provider: string
  model: string
  client: string
  clientIp: string
  apiKey: string
}

export type RequestCustomDates = {
  start: string
  end: string
  productionOnly?: boolean
  completedOnly?: boolean
}

export type RequestFilterState = {
  filters: RequestFilters
  range: RequestRange
  custom: RequestCustomDates
  runningOnly: boolean
}

export const DEFAULT_REQUEST_FILTERS: RequestFilters = {
  status: '',
  stream: '',
  event: '',
  origin: '',
  provider: '',
  model: '',
  client: ALL_CLIENTS,
  clientIp: '',
  apiKey: '',
}

export function requestRangeOptions(): ReadonlyArray<{ id: RequestRange; label: string }> {
  return [
    { id: 'today', label: t('今天') },
    { id: 'yesterday', label: t('昨天') },
    { id: '7', label: t('7 天') },
    { id: '30', label: t('30 天') },
    { id: 'month', label: t('本月') },
    { id: 'all', label: t('全部') },
    { id: 'custom', label: t('自定义') },
  ]
}

export function requestOriginOptions(): ReadonlyArray<{ id: RequestOriginFilter; label: string }> {
  return [
    { id: '', label: t('全部来源') },
    { id: 'gateway', label: t('网关转发') },
    { id: 'local_direct', label: t('本机直连') },
  ]
}

export function requestEventOptions(): ReadonlyArray<{ id: RequestEventFilter; label: string }> {
  return [
    { id: '', label: t('全部处理') },
    { id: 'retry', label: t('重试') },
    { id: 'sensitive', label: t('替换') },
    { id: 'privacy', label: t('脱敏 / 拦截') },
  ]
}

export function requestStreamOptions(): ReadonlyArray<{ id: RequestStreamFilter; label: string }> {
  return [
    { id: '', label: t('全部方式') },
    { id: 'stream', label: t('流式') },
    { id: 'non_stream', label: t('非流式') },
  ]
}

export function requestStatusOptions(): ReadonlyArray<{ id: RequestStatusTab; label: string }> {
  return [
    { id: 'all', label: t('全部') },
    { id: 'ok', label: t('成功') },
    { id: 'error', label: t('失败') },
    { id: 'running', label: t('进行中') },
  ]
}

/* ─── 日期区间（与 ui-shared/date-range.ts 同口径） ─────────── */

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

export function dayKey(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`
}

export function isDayKey(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const [year, month, day] = value.split('-').map(Number)
  const date = new Date(0)
  date.setFullYear(year, month - 1, day)
  date.setHours(0, 0, 0, 0)
  return dayKey(date) === value
}

export function defaultCustomDates(now = new Date()): RequestCustomDates {
  return {
    start: dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6)),
    end: dayKey(now),
    productionOnly: false,
    completedOnly: false,
  }
}

export function validCustomDates(value: unknown): RequestCustomDates | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as { start?: unknown; end?: unknown; productionOnly?: unknown; completedOnly?: unknown }
  if (typeof raw.start !== 'string' || typeof raw.end !== 'string') return null
  if (!isDayKey(raw.start) || !isDayKey(raw.end) || raw.start > raw.end) return null
  return {
    start: raw.start,
    end: raw.end,
    productionOnly: raw.productionOnly === true,
    completedOnly: raw.completedOnly === true,
  }
}

export function updateCustomDates(current: RequestCustomDates, patch: Partial<RequestCustomDates>): RequestCustomDates {
  const next = { ...current, ...patch }
  if (!isDayKey(next.start) || !isDayKey(next.end)) return current
  if (next.start > next.end) {
    if (patch.start !== undefined) next.end = next.start
    else next.start = next.end
  }
  return next
}

/** 与 ui-shared/date-range.ts 的 dateRangeQuery 逐字同口径。 */
export function dateRangeQuery(
  range: RequestRange,
  custom: RequestCustomDates,
  now = new Date(),
): { startDate?: string; endDate?: string } {
  if (range === 'all') return {}
  if (range === 'custom') return { startDate: custom.start, endDate: custom.end }
  const end = dayKey(now)
  if (range === 'yesterday') {
    const yesterday = dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))
    return { startDate: yesterday, endDate: yesterday }
  }
  if (range === 'today') return { startDate: end, endDate: end }
  if (range === 'month') return { startDate: dayKey(new Date(now.getFullYear(), now.getMonth(), 1)), endDate: end }
  if (range === '7' || range === '30') {
    return {
      startDate: dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - Number(range) + 1)),
      endDate: end,
    }
  }
  return {}
}

/* ─── 筛选状态与查询串 ───────────────────────────────────── */

export function clientFilterValue(value: string): string {
  return value === '' ? UNKNOWN_CLIENT : value
}

export function statusTabOf(filters: RequestFilters, runningOnly: boolean): RequestStatusTab {
  if (runningOnly) return 'running'
  if (filters.status === 'error') return 'error'
  if (filters.status === 'ok') return 'ok'
  return 'all'
}

export function applyStatusTab(
  filters: RequestFilters,
  tab: RequestStatusTab,
): { filters: RequestFilters; runningOnly: boolean } {
  if (tab === 'running') return { filters: { ...filters, status: '' }, runningOnly: true }
  return { filters: { ...filters, status: tab === 'all' ? '' : tab }, runningOnly: false }
}

/** 来源筛选是否偏离默认值（不含 status / 时间 / 仅进行中）。 */
export function hasActiveSourceFilters(filters: RequestFilters): boolean {
  return Boolean(
    filters.stream
    || filters.event
    || filters.origin
    || filters.provider
    || filters.model
    || filters.client !== ALL_CLIENTS
    || filters.clientIp.trim()
    || filters.apiKey,
  )
}

export function activeSourceFilterCount(filters: RequestFilters): number {
  return [
    filters.client !== ALL_CLIENTS,
    Boolean(filters.clientIp.trim()),
    Boolean(filters.provider),
    Boolean(filters.model),
    Boolean(filters.apiKey),
    Boolean(filters.origin),
    Boolean(filters.event),
    Boolean(filters.stream),
  ].filter(Boolean).length
}

/**
 * 列表 GET / 清理预览 GET / 清理 DELETE 共用的筛选参数（与桌面
 * requests-page-state.ts::buildFilterParams + source-filters.tsx::sourceParams 同口径）。
 * 列表额外参数（offset/limit/view/summary）由调用方追加。
 */
export function buildRequestFilterParams(
  filters: RequestFilters,
  range: RequestRange,
  custom: RequestCustomDates,
  runningOnly = false,
  now = new Date(),
): URLSearchParams {
  const params = new URLSearchParams()
  const dates = dateRangeQuery(range, custom, now)
  if (dates.startDate) params.set('startDate', dates.startDate)
  if (dates.endDate) params.set('endDate', dates.endDate)
  if (range === 'custom' && custom.productionOnly) params.set('productionOnly', '1')
  if (range === 'custom' && custom.completedOnly && !runningOnly) params.set('completedOnly', '1')
  const status = runningOnly ? 'running' : filters.status
  if (status) params.set('status', status)
  if (filters.stream) params.set('stream', filters.stream)
  if (filters.event) params.set('event', filters.event)
  if (filters.origin) params.set('origin', filters.origin)
  if (filters.provider) params.set('provider', filters.provider)
  if (filters.model) params.set('model', filters.model)
  if (filters.clientIp.trim()) params.set('clientIp', filters.clientIp.trim())
  if (filters.client !== ALL_CLIENTS) {
    // 与桌面 sourceParams 一致：未记录客户端走显式空串 `client=`。
    params.set('client', filters.client === UNKNOWN_CLIENT ? '' : filters.client)
  }
  if (filters.apiKey) params.set('apiKey', filters.apiKey)
  return params
}

export function buildRequestListParams(
  state: RequestFilterState,
  options: { offset?: number; limit?: number; summary?: '0' | 'facets' | 'full' },
  now = new Date(),
): URLSearchParams {
  const params = buildRequestFilterParams(
    state.filters,
    state.range,
    state.custom,
    state.runningOnly,
    now,
  )
  params.set('offset', String(Math.max(0, options.offset ?? 0)))
  params.set('limit', String(Math.max(1, Math.min(500, options.limit ?? 50))))
  params.set('view', 'list')
  params.set('summary', options.summary ?? 'facets')
  return params
}

/** 清理弹窗请求串：桌面 request-clear-modal.tsx handleExecute 的逐条等价。 */
export function buildClearRequestQuery(
  state: RequestFilterState,
  selection: { clearRaw: boolean; clearRequests: boolean; clearReports: boolean },
  now = new Date(),
): string {
  const filterParams = buildRequestFilterParams(
    state.filters,
    state.range,
    state.custom,
    state.runningOnly,
    now,
  )
  const hasFilters = filterParams.toString().length > 0
  const effectiveRaw = selection.clearRaw || selection.clearRequests
  const effectiveReports = !hasFilters && selection.clearReports
  const parts = new URLSearchParams()
  parts.set('clearRaw', effectiveRaw ? '1' : '0')
  parts.set('clearRequests', selection.clearRequests ? '1' : '0')
  parts.set('clearReports', effectiveReports ? '1' : '0')
  if (!hasFilters) {
    parts.set('all', '1')
    return parts.toString()
  }
  const merged = new URLSearchParams()
  for (const [key, value] of parts.entries()) merged.append(key, value)
  for (const [key, value] of filterParams.entries()) merged.append(key, value)
  return merged.toString()
}

/* ─── 汇总条（request-summary-bar.tsx） ────────────────────── */

export type RequestSummary = {
  total: number
  completed: number
  ok: number
  failed: number
  running: number
  stream: number
  nonStream: number
  retried: number
  sensitive: number
  privacy: number
  costUsd: number | null
}

function countOf(value: unknown): number {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0
}

export function normalizeRequestSummary(raw: unknown): RequestSummary | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const record = raw as Record<string, unknown>
  const cost = Number(record.costUsd)
  return {
    total: countOf(record.total),
    completed: countOf(record.completed),
    ok: countOf(record.ok),
    failed: countOf(record.failed),
    running: countOf(record.running),
    stream: countOf(record.stream),
    nonStream: countOf(record.nonStream),
    retried: countOf(record.retried),
    sensitive: countOf(record.sensitive),
    privacy: countOf(record.privacy),
    costUsd: record.costUsd !== null && record.costUsd !== undefined && Number.isFinite(cost) ? cost : null,
  }
}

/* ─── 阶段（request-phase.ts） ──────────────────────────────── */

export const REQUEST_PHASES = ['connecting', 'waiting', 'streaming', 'retrying', 'queued'] as const
export type RequestPhase = (typeof REQUEST_PHASES)[number]

function phaseLabelKey(phase: RequestPhase): string {
  switch (phase) {
    case 'connecting': return '连接中'
    case 'waiting': return '等待响应'
    case 'streaming': return '响应中'
    case 'retrying': return '重试中'
    case 'queued': return '排队中'
  }
}

function phaseTitleKey(phase: RequestPhase | ''): string {
  switch (phase) {
    case 'connecting': return '请求已受理，正在选路、取凭证、建立上游连接'
    case 'waiting': return '上游请求已发出，正在等第一个字节到达（模型的思考时间也在这段）'
    case 'streaming': return '首帧已到，上游内容正在下发'
    case 'retrying': return '本轮尝试失败，正在退避等待或切换到下一个账号'
    case 'queued': return '上游模型繁忙，请求已排进上游队列；网关正按上游建议的时长等待后重发（不是登录态或额度问题）'
    default: return '请求正在转发中，用时列显示的是已用时'
  }
}

export type RequestPhaseInput = {
  status?: number | string | null
  error?: string | null
  phase?: string | null
  phaseStartedAt?: number | string | null
  phaseElapsedMs?: number | string | null
  ts?: number | string | null
}

export function phaseOf(entry: unknown): RequestPhase | '' {
  const raw = String((entry as RequestPhaseInput | null)?.phase ?? '').trim().toLowerCase()
  return (REQUEST_PHASES as readonly string[]).includes(raw) ? (raw as RequestPhase) : ''
}

export function phaseLabelOf(entry: unknown): string {
  const phase = phaseOf(entry)
  return phase ? t(phaseLabelKey(phase)) : t('进行中')
}

export function phaseTitleOf(entry: unknown): string {
  return t(phaseTitleKey(phaseOf(entry)))
}

export function phaseElapsedMsOf(entry: unknown, now = Date.now()): number | null {
  const source = entry as RequestPhaseInput | null
  const raw: unknown = source?.phaseElapsedMs
  if (raw !== null && raw !== undefined && raw !== '') {
    const server = Number(raw)
    if (Number.isFinite(server) && server >= 0) return server
  }
  const started = Number(source?.phaseStartedAt)
  if (!Number.isFinite(started) || started <= 0) return null
  const local = now - started
  return Number.isFinite(local) ? Math.max(0, local) : null
}

export function phaseElapsedText(ms: unknown): string {
  if (ms === null || ms === undefined || ms === '') return ''
  const value = Number(ms)
  if (!Number.isFinite(value) || value < 0) return ''
  const seconds = Math.max(1, Math.floor(value / 1000))
  if (seconds < 60) return t('{n}秒', { n: seconds })
  return t('{m}分{s}秒', { m: Math.floor(seconds / 60), s: seconds % 60 })
}

/** 在途行的阶段计时随本地时钟推移（与桌面 requests-page.tsx displayEntry 同口径）。 */
export function withPhaseDrift<T extends RequestPhaseInput>(entry: T, driftMs: number): T {
  if (!(driftMs > 0) || typeof entry.phaseElapsedMs !== 'number' || !Number.isFinite(entry.phaseElapsedMs)) {
    return entry
  }
  if (!isRequestRunning(entry)) return entry
  return { ...entry, phaseElapsedMs: entry.phaseElapsedMs + driftMs }
}

export type PhaseStepId = 'connecting' | 'waiting' | 'streaming'
export type PhaseStepState = 'done' | 'active' | 'pending' | 'failed'
export type PhaseTimelineStep = { id: PhaseStepId; label: string; state: PhaseStepState }

/**
 * 详情里的阶段时间线（对齐 request-phase 的五种在途阶段）。
 * - 在途：按 phase 定位当前步；queued/retrying 作为附加说明由 phaseBadge 展示；
 * - 终态成功：三步全完成；
 * - 终态失败：连接完成、等待失败、响应未开始。
 */
export function phaseTimelineOf(entry: unknown): PhaseTimelineStep[] {
  const phase = phaseOf(entry)
  const running = isRequestRunning(entry)
  const ok = isRequestOk(entry)
  const labels: Record<PhaseStepId, string> = {
    connecting: t('连接中'),
    waiting: t('等待响应'),
    streaming: t('响应中'),
  }
  const steps: PhaseStepId[] = ['connecting', 'waiting', 'streaming']
  if (running) {
    if (phase === 'connecting' || phase === '') {
      return steps.map((id, i) => ({ id, label: labels[id], state: i === 0 ? 'active' : 'pending' }))
    }
    if (phase === 'queued' || phase === 'retrying' || phase === 'waiting') {
      return steps.map((id, i) => ({
        id,
        label: labels[id],
        state: i === 0 ? 'done' : i === 1 ? 'active' : 'pending',
      }))
    }
    return steps.map((id, i) => ({
      id,
      label: labels[id],
      state: i < 2 ? 'done' : 'active',
    }))
  }
  if (ok) {
    return steps.map(id => ({ id, label: labels[id], state: 'done' }))
  }
  return steps.map((id, i) => ({
    id,
    label: labels[id],
    state: i === 0 ? 'done' : i === 1 ? 'failed' : 'pending',
  }))
}

/* ─── 明细判定 / 速度 / 耗时拆解 ───────────────────────────── */

export function isRequestRunning(entry: unknown): boolean {
  if (!entry || typeof entry !== 'object') return false
  const row = entry as RequestPhaseInput
  const status = Number(row.status)
  return (Number.isFinite(status) ? status : 0) === 0
}

export function isRequestOk(entry: unknown): boolean {
  if (!entry || typeof entry !== 'object') return false
  const row = entry as RequestPhaseInput
  const status = Number(row.status) || 0
  const error = typeof row.error === 'string' ? row.error.trim() : ''
  return status >= 200 && status < 300 && !error
}

export function resolveStreamState(entry: unknown): 'stream' | 'non_stream' | 'unknown' {
  if (!entry || typeof entry !== 'object') return 'unknown'
  const row = entry as {
    isStream?: boolean | null
    firstResponseMs?: unknown
    durationMs?: unknown
  }
  if (row.isStream === true) return 'stream'
  if (row.isStream === false) return 'non_stream'
  const first = Number(row.firstResponseMs)
  const duration = Number(row.durationMs)
  if (Number.isFinite(first) && first > 0 && Number.isFinite(duration) && duration > first) return 'stream'
  return 'unknown'
}

export type RequestSpeedInfo = { rate: number | null; text: string; estimated: boolean; reason: string }

function formatRateNumber(rate: number): string {
  return rate >= 100 ? String(Math.round(rate)) : rate.toFixed(1)
}

/** 精简版测量口径（对齐 request-speed.ts 的 exact / estimated / legacy 主路径）。 */
export function measureRequestSpeed(entry: unknown): RequestSpeedInfo {
  const row = (entry && typeof entry === 'object' ? entry : {}) as {
    completionTokens?: unknown
    reasoningTokens?: unknown
    isStream?: boolean | null
    decodeTokens?: unknown
    decodeMs?: unknown
    decodeStatus?: unknown
    durationMs?: unknown
    firstResponseMs?: unknown
    origin?: unknown
    status?: unknown
  }
  const completion = Number(row.completionTokens) || 0
  const status = typeof row.decodeStatus === 'string' ? row.decodeStatus.trim() : ''
  const empty = (reason: string): RequestSpeedInfo => ({ rate: null, text: '', estimated: false, reason })
  if (row.isStream === false || status === 'non_stream') return empty('non_stream')
  if (row.isStream === true) {
    const decodeTokens = Number(row.decodeTokens)
    const decodeMs = Number(row.decodeMs)
    if (Number.isFinite(decodeTokens) && decodeTokens > 0 && Number.isFinite(decodeMs) && decodeMs > 0) {
      const rate = decodeTokens / (decodeMs / 1000)
      if (!Number.isFinite(rate) || rate <= 0 || rate > 10000) return empty('upstream_burst')
      const estimated = status === 'estimated'
      return {
        rate,
        text: estimated ? `≈ ${formatRateNumber(rate)} tok/s` : `${formatRateNumber(rate)} tok/s`,
        estimated,
        reason: estimated ? 'estimated' : 'exact',
      }
    }
    if (
      status === 'too_short'
      || status === 'upstream_burst'
      || status === 'hidden_reasoning'
      || status === 'no_data'
    ) {
      return empty(status)
    }
    if (completion <= 0) return empty('no_data')
    const duration = Number(row.durationMs)
    const first = Number(row.firstResponseMs)
    if (Number.isFinite(duration) && Number.isFinite(first) && first > 0 && first < duration) {
      const genMs = duration - first
      const rate = completion / (genMs / 1000)
      if (Number.isFinite(rate) && rate > 0 && rate <= 10000 && completion >= 20 && genMs >= 400) {
        return { rate, text: `≈ ${formatRateNumber(rate)} tok/s`, estimated: true, reason: 'estimated' }
      }
    }
    return empty('unmeasurable')
  }
  const duration = Number(row.durationMs)
  const first = Number(row.firstResponseMs)
  if (completion <= 0 || !Number.isFinite(duration) || duration <= 0) return empty('no_data')
  if (!Number.isFinite(first) || first <= 0 || first >= duration) return empty('unmeasurable')
  const genMs = duration - first
  const rate = completion / (genMs / 1000)
  if (!Number.isFinite(rate) || rate <= 0 || rate > 10000 || completion < 20 || genMs < 200) {
    return empty('unmeasurable')
  }
  return { rate, text: `${formatRateNumber(rate)} tok/s`, estimated: false, reason: 'legacy' }
}

export type TimingWaterfall =
  | { kind: 'failed'; totalMs: number }
  | { kind: 'non_stream'; totalMs: number }
  | { kind: 'split'; totalMs: number; firstMs: number; genMs: number; ttftPct: number; genPct: number; running: boolean; speed: string }
  | { kind: 'running_wait'; totalMs: number }
  | { kind: 'unknown'; totalMs: number }

/** 与桌面 request-timing-waterfall.tsx 的分段判定一致。 */
export function timingWaterfallOf(entry: unknown, now = Date.now()): TimingWaterfall {
  const row = (entry && typeof entry === 'object' ? entry : {}) as {
    ts?: unknown
    durationMs?: unknown
    firstResponseMs?: unknown
    status?: unknown
    error?: unknown
  }
  const running = isRequestRunning(entry)
  const ok = isRequestOk(entry)
  const failed = !running && !ok
  const streamState = resolveStreamState(entry)
  const ts = Number(row.ts)
  const elapsedMs = running && Number.isFinite(ts) && ts > 0 ? Math.max(0, now - ts) : 0
  const totalRaw = running ? elapsedMs : Number(row.durationMs)
  const totalMs = Math.max(0, Number.isFinite(totalRaw) ? totalRaw : 0)
  const firstRaw = Number(row.firstResponseMs)
  const firstMs = Number.isFinite(firstRaw) ? Math.max(0, firstRaw) : 0
  if (failed) return { kind: 'failed', totalMs }
  if (streamState === 'non_stream') return { kind: 'non_stream', totalMs }
  const hasSplit = totalMs > 0 && firstMs > 0 && firstMs <= totalMs
  if (hasSplit) {
    const ttftPct = Math.min(96, Math.max(4, Math.round((firstMs / totalMs) * 100)))
    const genMs = Math.max(0, totalMs - firstMs)
    const genPct = Math.max(0, 100 - ttftPct)
    const speed = ok ? measureRequestSpeed(entry).text : ''
    return { kind: 'split', totalMs, firstMs, genMs, ttftPct, genPct, running, speed }
  }
  if (running) return { kind: 'running_wait', totalMs }
  return { kind: 'unknown', totalMs }
}

export function formatDurationExact(ms: number): string {
  const rounded = Math.max(0, Math.round(ms))
  if (rounded < 1000) return `${rounded}ms`
  const seconds = Math.floor(rounded / 1000)
  if (seconds >= 60) return t('{m}分{s}秒', { m: Math.floor(seconds / 60), s: seconds % 60 })
  const millis = rounded % 1000
  return millis > 0 ? t('{s}秒{ms}ms', { s: seconds, ms: millis }) : t('{n}秒', { n: seconds })
}

/* ─── 原始报文（request-raw-panes / request-detail-guard） ─── */

export type RawBodies = {
  id: string
  requestBody: string
  responseBody: string
  truncated: boolean
}

function textOf(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return ''
  }
}

export type RawPaneDebug = {
  url: string
  provider: string
  status: string
  requestHeaders: string
  requestBody: string
  responseHeaders: string
  responseBody: string
  truncated: boolean
}

export function debugTrafficSegments(data: RawPaneDebug | null): Array<{ key: string; label: string; text: string }> {
  if (!data) return []
  return [
    { key: 'requestHeaders', label: t('请求头'), text: data.requestHeaders },
    { key: 'requestBody', label: t('请求体'), text: data.requestBody },
    { key: 'responseHeaders', label: t('响应头'), text: data.responseHeaders },
    { key: 'responseBody', label: t('响应体'), text: data.responseBody },
  ]
}

export function hasDebugTraffic(data: RawPaneDebug | null): boolean {
  if (!data) return false
  return Boolean(
    data.requestHeaders.trim()
    || data.requestBody.trim()
    || data.responseHeaders.trim()
    || data.responseBody.trim(),
  )
}

export function normalizeDebugTraffic(raw: unknown): RawPaneDebug | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const record = raw as Record<string, unknown>
  return {
    url: typeof record.url === 'string' ? record.url : '',
    provider: typeof record.provider === 'string' ? record.provider : '',
    status: record.status === null || record.status === undefined ? '-' : String(record.status),
    requestHeaders: textOf(record.requestHeaders),
    requestBody: textOf(record.requestBody),
    responseHeaders: textOf(record.responseHeaders),
    responseBody: textOf(record.responseBody),
    truncated: record.truncated === true,
  }
}

export function normalizeRawBodies(raw: unknown): RawBodies | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const record = raw as Record<string, unknown>
  return {
    id: typeof record.id === 'string' ? record.id : '',
    requestBody: textOf(record.requestBody),
    responseBody: textOf(record.responseBody),
    truncated: record.truncated === true,
  }
}

export function hasRawBodies(body: RawBodies | null): boolean {
  return Boolean(body && (body.requestBody.trim() || body.responseBody.trim()))
}

export function utf8ByteLength(text: string): number {
  let bytes = 0
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code < 0x80) bytes += 1
    else if (code < 0x800) bytes += 2
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4
        i += 1
      } else {
        bytes += 3
      }
    } else bytes += 3
  }
  return bytes
}

export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`
  return `${Math.round(bytes)} B`
}

export function splitSafeRanges(text: string, chunkChars = 65536): Array<[number, number]> {
  const len = text.length
  if (len === 0) return []
  const size = Math.max(1024, chunkChars)
  const ranges: Array<[number, number]> = []
  let start = 0
  while (start < len) {
    let end = Math.min(len, start + size)
    if (end < len) {
      const prev = text.charCodeAt(end - 1)
      const next = text.charCodeAt(end)
      if (prev >= 0xd800 && prev <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
        end = end + 1 <= len ? end + 1 : Math.max(start + 1, end - 1)
      }
    }
    ranges.push([start, end])
    start = end
  }
  return ranges
}

/* ─── 清理预览（request-clear-modal） ──────────────────────── */

export type ClearPreview = {
  all: number
  raw: number
  downstreamRaw: number | null
  upstreamRaw: number | null
  reportDays: number
  reportTokens: number
  creditRows: number
  dbBytes: number
  vacuumRunning: boolean
}

function countOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  const count = Number(value)
  return Number.isSafeInteger(count) && count >= 0 ? count : null
}

export function normalizeClearPreview(raw: unknown): ClearPreview | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const record = raw as Record<string, unknown>
  const all = countOrNull(record.all)
  const rawCount = countOrNull(record.raw)
  if (all === null || rawCount === null) return null
  return {
    all,
    raw: rawCount,
    downstreamRaw: countOrNull(record.downstreamRaw),
    upstreamRaw: countOrNull(record.upstreamRaw),
    reportDays: countOrNull(record.reportDays) ?? 0,
    reportTokens: Math.max(0, Number(record.reportTokens) || 0),
    creditRows: countOrNull(record.creditRows) ?? 0,
    dbBytes: Math.max(0, Number(record.dbBytes) || 0),
    vacuumRunning: record.vacuumRunning === true,
  }
}

export function isNotFoundError(error: unknown): boolean {
  if (error && typeof error === 'object' && 'status' in error) {
    if (Number((error as { status?: unknown }).status) === 404) return true
  }
  const message = error instanceof Error ? error.message : String(error ?? '')
  return /未找到该请求的原始报文|该请求没有保存原始报文|\bHTTP\s*404\b|\b404\s*Not\s*Found\b/i.test(message)
}

/* ─── 本地持久化（记住时间档位与每页条数） ─────────────────── */

const RANGE_STORAGE_KEY = 'agent2api.mobile.requests.range'
const PAGE_SIZE_STORAGE_KEY = 'agent2api.mobile.requests.pageSize'
const CUSTOM_DATES_STORAGE_KEY = 'agent2api.mobile.requests.customDates'

export function readSavedRange(): RequestRange {
  try {
    const saved = localStorage.getItem(RANGE_STORAGE_KEY)
    if (saved && ['today', 'yesterday', '7', '30', 'month', 'all', 'custom'].includes(saved)) {
      return saved as RequestRange
    }
  } catch { /* 存储不可用时使用默认值 */ }
  return 'all'
}

export function saveRange(range: RequestRange): void {
  try {
    localStorage.setItem(RANGE_STORAGE_KEY, range)
  } catch { /* ignore */ }
}

export function readSavedCustomDates(): RequestCustomDates {
  try {
    const raw = localStorage.getItem(CUSTOM_DATES_STORAGE_KEY)
    if (raw) {
      const parsed = validCustomDates(JSON.parse(raw))
      if (parsed) return parsed
    }
  } catch { /* 存储不可用时使用近 7 天 */ }
  return defaultCustomDates()
}

export function saveCustomDates(custom: RequestCustomDates): void {
  try {
    localStorage.setItem(CUSTOM_DATES_STORAGE_KEY, JSON.stringify({
      start: custom.start,
      end: custom.end,
      productionOnly: custom.productionOnly === true,
      completedOnly: custom.completedOnly === true,
    }))
  } catch { /* ignore */ }
}

export function readSavedPageSize(): number {
  try {
    const saved = Number(localStorage.getItem(PAGE_SIZE_STORAGE_KEY))
    if ((REQUEST_PAGE_SIZES as readonly number[]).includes(saved)) return saved
  } catch { /* ignore */ }
  return 50
}

export function savePageSize(size: number): void {
  try {
    localStorage.setItem(PAGE_SIZE_STORAGE_KEY, String(size))
  } catch { /* ignore */ }
}

export function formatTokenCount(value: number): string {
  const n = Math.max(0, Number(value) || 0)
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`
  if (n >= 1e6) return `${(n / 1e6).toFixed(2)}M`
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`
  return n.toLocaleString()
}
