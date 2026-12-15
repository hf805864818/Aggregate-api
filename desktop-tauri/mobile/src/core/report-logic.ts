/**
 * 手机端「报表」纯逻辑：数据整形、差分、聚合与布局计算。
 *
 * 本文件不依赖 React / DOM / window / i18n，可被 `node --test` 直接导入（类型擦除）。
 * 口径与桌面端 `ui-islands/src/islands/report/*` 保持一致，但面向手机端简化：
 *   - 趋势图不做多层堆叠，按维度/指标/项目出单序列；
 *   - 热力图支持按天（周列）/按周/按月矩阵，格子读数走点选而非悬停；
 *   - 积分报表完整保留按天差分、分页与「偏低 / 不完整」语义。
 */

/* ─── 数据形状（与 /api/stats/summary、/api/stats/credits 对齐，字段可缺省） ─── */

export type ReportRange = 'today' | 'yesterday' | '7' | '30' | 'month' | 'all' | 'custom'
export const REPORT_RANGES: readonly ReportRange[] = ['today', 'yesterday', '7', '30', 'month', 'all', 'custom']
export type ReportOrigin = 'all' | 'gateway' | 'local_direct'
export type CustomDates = { start: string; end: string }

export type ReportUsage = {
  requests?: number
  success?: number | null
  failures?: number | null
  totalTokens?: number
  successRate?: number | null
  promptTokens?: number | null
  completionTokens?: number | null
  cacheReadTokens?: number | null
  cacheRate?: number | null
  tokenDetailsComplete?: boolean
  costUsd?: number
  unpricedRequests?: number
  lastUsedAt?: number | null
}

export type ReportSlice = ReportUsage & {
  id?: string
  model?: string
  label?: string
  tokens?: number
  /** clients：客户端展示名；source_breakdown 里 id 即客户端标识 */
  source?: string
  filterValue?: string
  state?: 'enabled' | 'disabled' | 'deleted'
}

export type ReportDay = ReportUsage & {
  date?: string
  tokens?: number
  requests?: number
  models?: ReportSlice[]
  clients?: ReportSlice[]
  apiKeys?: ReportSlice[]
}

export type ReportHour = ReportUsage & {
  hour?: string
  rate?: number
  hitTokens?: number
  inputTokens?: number
  tokensPerSec?: number | null
  speedDecodeTokens?: number
  speedDecodeMs?: number
  speedSamples?: number
  models?: ReportSlice[]
}

export type ReportGroup = ReportSlice & {
  provider?: string
  providerLabel?: string
  percentage?: number
  mergedSources?: string[]
}

export type CacheRateWindow = { inputTokens?: number; hitTokens?: number; rate?: number }

export type HeatmapDay = { date?: string; requests?: number; tokens?: number; costUsd?: number }
export type HeatmapWeek = { year: number; week: number; requests?: number; tokens?: number; costUsd?: number }
export type HeatmapMonth = { year: number; month: number; requests?: number; tokens?: number; costUsd?: number }

export type ReportApiKeyDetail = {
  filterValue?: string
  label?: string
  requests?: number
  totalTokens?: number
  costUsd?: number
  unpricedRequests?: number
  detailsComplete?: boolean
  clients?: ReportGroup[]
  models?: ReportGroup[]
}

export type ReportClientDetail = {
  id?: string
  label?: string
  requests?: number
  totalTokens?: number
  costUsd?: number
  unpricedRequests?: number
  apiKeysComplete?: boolean
  modelsComplete?: boolean
  apiKeys?: ReportGroup[]
  models?: ReportGroup[]
}

export type ReportOverview = ReportUsage & {
  successful?: number
  tokens?: number
  activeDays?: number
  streak?: number
  topModel?: { model?: string; tokens?: number; percentage?: number } | null
}

export type ReportSummary = {
  range?: string
  startDate?: string
  endDate?: string
  origin?: string
  hasLocalDirect?: boolean
  currency?: 'usd' | 'cny'
  exchangeRate?: number
  fx?: { rate: number; updatedAt: number; stale: boolean; fallback: boolean }
  overview?: ReportOverview
  providers?: ReportGroup[]
  accounts?: ReportGroup[]
  models?: ReportGroup[]
  clients?: ReportGroup[]
  clientIps?: ReportGroup[]
  apiKeys?: ReportGroup[]
  apiKeyDetail?: ReportApiKeyDetail | null
  clientDetail?: ReportClientDetail | null
  heatmap?: HeatmapDay[]
  heatmapWeeks?: HeatmapWeek[]
  heatmapMonths?: HeatmapMonth[]
  cacheRates?: Record<string, CacheRateWindow>
  cacheTrend24h?: ReportHour[]
  dailyTrend?: ReportDay[]
}

export type ReportCreditDay = { date: string; creditUsed: number; resets: number; partial: boolean }
export type ReportCreditAccount = {
  id: string
  label: string
  creditUsed: number
  resets: number
  partial: boolean
  daily?: ReportCreditDay[]
}
export type ReportCreditReport = {
  range: string
  startDate: string
  endDate: string
  currency: string
  totalCreditUsed: number
  firstSnapshotAt: number | null
  accounts: ReportCreditAccount[]
}
export type CreditPoint = { date: string; value: number | null; resets: number; partial: boolean }

/* ─── 基础读数 ─── */

export function amount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

export function measured(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

export function sumUsage(rows: ReportUsage[]): ReportUsage {
  const sum = (key: keyof ReportUsage) => rows.reduce<number>((total, row) => total + amount(row[key]), 0)
  const complete = (key: keyof ReportUsage) => rows.every(row => measured(row[key]) !== null)
  const requests = sum('requests')
  const success = complete('success') ? sum('success') : null
  const promptTokens = complete('promptTokens') ? sum('promptTokens') : null
  const completionTokens = complete('completionTokens') ? sum('completionTokens') : null
  const cacheReadTokens = complete('cacheReadTokens') ? sum('cacheReadTokens') : null
  return {
    requests,
    success,
    totalTokens: sum('totalTokens'),
    failures: success === null ? null : Math.max(0, requests - success),
    successRate: success === null || !requests ? null : success / requests,
    promptTokens,
    completionTokens,
    cacheReadTokens,
    cacheRate: promptTokens && cacheReadTokens !== null ? cacheReadTokens / promptTokens : null,
    tokenDetailsComplete: promptTokens !== null && completionTokens !== null && cacheReadTokens !== null,
    costUsd: sum('costUsd'),
    unpricedRequests: sum('unpricedRequests'),
  }
}

/** 后端 rate 是比值而非百分数，且合法地可能超过 1。 */
export function formatPercentRate(rate: unknown): string {
  if (rate === null || rate === undefined || rate === '') return '—'
  const numeric = Number(rate)
  if (!Number.isFinite(numeric)) return '—'
  return `${(numeric * 100).toFixed(1)}%`
}

/** 与桌面 report-charts.formatSpeedRate 同口径：≥100 取整，其余 1 位小数。 */
export function formatSpeedRate(rate: unknown): string {
  const numeric = Number(rate)
  if (!Number.isFinite(numeric) || numeric <= 0) return '—'
  const text = numeric >= 100 ? String(Math.round(numeric)) : numeric.toFixed(1)
  return `${text} tok/s`
}

export function formatUsagePercent(rate: number): string {
  return rate > 0 && rate < 0.001 ? '<0.1%' : formatPercentRate(rate)
}

/** 积分数字：最多两位小数，整数不带 .00（与桌面 Intl 口径一致）。 */
export function formatCreditNumber(value: number): string {
  if (!Number.isFinite(value)) return '—'
  const rounded = Math.round(value * 100) / 100
  const text = rounded.toFixed(2).replace(/\.?0+$/, '')
  const [whole, frac] = text.split('.')
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return frac ? `${grouped}.${frac}` : grouped
}

/* ─── 时间范围与自定义区间 ─── */

const DAY_KEY_RE = /^\d{4}-\d{2}-\d{2}$/

export function isDayKey(value: unknown): value is string {
  if (typeof value !== 'string' || !DAY_KEY_RE.test(value)) return false
  const [year, month, day] = value.split('-').map(Number)
  const date = new Date(0)
  date.setFullYear(year, month - 1, day)
  date.setHours(0, 0, 0, 0)
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day
}

export function dayKey(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export function defaultCustomDates(now = new Date()): CustomDates {
  return { start: dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6)), end: dayKey(now) }
}

/**
 * 自定义区间改一端：只采纳合法 YYYY-MM-DD；两端交叉时把另一端拉齐到同一天
 * （与 ui-shared/date-range.updateCustomRange 同口径）。
 */
export function updateCustomDates(range: CustomDates, patch: Partial<CustomDates>): CustomDates {
  const next = { ...range, ...patch }
  if (!isDayKey(next.start) || !isDayKey(next.end)) return range
  if (next.start > next.end) next[patch.start !== undefined ? 'end' : 'start'] = patch.start ?? next.end
  return next
}

export type ReportQueryOptions = {
  range: ReportRange
  dates?: CustomDates
  origin?: ReportOrigin
  view?: string
  apiKey?: string
  client?: string
}

/** 构造 /api/stats/summary 查询串；range=custom 时校验并带起止日期。 */
export function reportSummaryPath(options: ReportQueryOptions): { ok: true; path: string } | { ok: false; error: string } {
  const params: string[] = [`range=${encodeURIComponent(options.range)}`]
  if (options.range === 'custom') {
    if (!options.dates || !isDayKey(options.dates.start) || !isDayKey(options.dates.end)) {
      return { ok: false, error: 'invalid custom range' }
    }
    if (options.dates.start > options.dates.end) return { ok: false, error: 'start after end' }
    params.push(`startDate=${encodeURIComponent(options.dates.start)}`)
    params.push(`endDate=${encodeURIComponent(options.dates.end)}`)
  }
  if (options.origin && options.origin !== 'all') params.push(`origin=${encodeURIComponent(options.origin)}`)
  if (options.view) params.push(`view=${encodeURIComponent(options.view)}`)
  if (options.apiKey) params.push(`apiKey=${encodeURIComponent(options.apiKey)}`)
  if (options.client) params.push(`client=${encodeURIComponent(options.client)}`)
  return { ok: true, path: `/api/stats/summary?${params.join('&')}` }
}

/** 构造 /api/stats/credits 查询串（不接受来源/Key 筛选，口径与摘要一致）。 */
export function reportCreditsPath(range: ReportRange, dates?: CustomDates): { ok: true; path: string } | { ok: false; error: string } {
  const base = reportSummaryPath({ range, dates })
  if (!base.ok) return base
  return { ok: true, path: base.path.replace('/api/stats/summary', '/api/stats/credits') }
}

/* ─── 概览指标 ─── */

export type OverviewView = {
  requests: number
  successful: number
  successRate: number | null
  tokens: number
  costUsd: number
  unpricedRequests: number
  activeDays: number
  totalDays: number
  streak: number
  cacheRead: number | null
  cacheInput: number | null
  cacheRate: number | null
  topModel: { model: string; tokens: number; percentage: number } | null
}

export function overviewView(summary: ReportSummary | null): OverviewView {
  const overview = summary?.overview || {}
  const requests = amount(overview.requests)
  const successful = amount(overview.successful)
  const fallback = sumUsage((summary?.clients || []).map(row => ({ ...row })))
  const sourceComplete = Boolean(summary?.clients)
    && (summary?.clients || []).reduce((sum, row) => sum + amount(row.requests), 0) === requests
  const cached = measured(overview.cacheReadTokens) ?? (sourceComplete ? measured(fallback.cacheReadTokens) : null)
  const input = measured(overview.promptTokens) ?? (sourceComplete ? measured(fallback.promptTokens) : null)
  const top = overview.topModel
  return {
    requests,
    successful,
    successRate: requests > 0 ? successful / requests : null,
    tokens: amount(overview.tokens),
    costUsd: amount(overview.costUsd),
    unpricedRequests: amount(overview.unpricedRequests),
    activeDays: amount(overview.activeDays),
    totalDays: Array.isArray(summary?.dailyTrend) ? summary.dailyTrend.length : 0,
    streak: amount(overview.streak),
    cacheRead: cached,
    cacheInput: input,
    cacheRate: input && input > 0 && cached !== null ? cached / input : null,
    topModel: top && top.model
      ? { model: String(top.model), tokens: amount(top.tokens), percentage: amount(top.percentage) }
      : null,
  }
}

/* ─── 排行（Top 账号 / Top 提供商 / 模型） ─── */

export type RankRow = {
  key: string
  id: string
  name: string
  provider?: string
  providerLabel?: string
  tokens: number
  requests: number
  costUsd: number
  share: number
  percentText: string
  tokensText: string
  barWidth: number
  mergedSources?: string[]
}

export type RankView = {
  rows: RankRow[]
  shown: RankRow[]
  total: number
  totalTokens: number
  shownShare: number
  count: number
}

export function rankView(
  list: ReportGroup[] | undefined,
  limit: number,
  formatTokens: (value: number) => string,
  unknownName: string,
): RankView {
  const raw = (Array.isArray(list) ? list : [])
    .map((item, index) => {
      const id = String(item?.id ?? item?.model ?? '').trim()
      const tokens = amount(item?.totalTokens ?? item?.tokens)
      return {
        key: `${index}-${id || 'unknown'}`,
        id,
        label: String(item?.label ?? item?.model ?? '').trim(),
        provider: item?.provider || undefined,
        providerLabel: item?.providerLabel || undefined,
        tokens,
        requests: amount(item?.requests),
        costUsd: amount(item?.costUsd),
        mergedSources: Array.isArray(item?.mergedSources) && item.mergedSources.length > 1 ? item.mergedSources : undefined,
      }
    })
    .filter(item => item.tokens > 0)
  const total = raw.reduce((sum, item) => sum + item.tokens, 0)
  const rows: RankRow[] = [...raw]
    .sort((left, right) => right.tokens - left.tokens || left.id.localeCompare(right.id))
    .map(item => {
      const name = item.label || item.id || unknownName
      const share = total > 0 ? item.tokens / total : 0
      return {
        key: item.key,
        id: item.id,
        name,
        provider: item.provider,
        providerLabel: item.providerLabel,
        tokens: item.tokens,
        requests: item.requests,
        costUsd: item.costUsd,
        share,
        percentText: `${(share * 100).toFixed(1)}%`,
        tokensText: formatTokens(item.tokens),
        barWidth: Math.max(2, Math.min(100, share * 100)),
        mergedSources: item.mergedSources,
      }
    })
  const shown = limit > 0 ? rows.slice(0, limit) : rows
  const shownShare = shown.reduce((sum, row) => sum + row.share, 0)
  return { rows, shown, total, totalTokens: total, shownShare, count: rows.length }
}

/* ─── 用量分布（环形图 + 合并小项） ─── */

export const DONUT_THRESHOLDS = [0.1, 0.5, 1, 2, 3, 5] as const

export type DonutDatum = {
  key: string
  name: string
  tokens: number
  requests: number
  percentage: number
  colorIndex: number
  other?: boolean
  members?: DonutDatum[]
}

export type DonutView = {
  total: number
  data: DonutDatum[]
  rows: DonutDatum[]
  count: number
  mergedCount: number
  otherLabel: string
}

function usageGroups(list: ReportGroup[] | undefined) {
  return (Array.isArray(list) ? list : [])
    .map(item => ({
      name: String(item?.label ?? item?.model ?? item?.id ?? '').trim(),
      tokens: amount(item?.totalTokens ?? item?.tokens),
      requests: amount(item?.requests),
    }))
    .filter(item => item.tokens > 0)
    .sort((left, right) => right.tokens - left.tokens)
}

export function donutView(
  list: ReportGroup[] | undefined,
  thresholdPct: number,
  unknownLabel: string,
  otherLabel: (count: number) => string,
): DonutView | null {
  const groups = usageGroups(list)
  if (!groups.length) return null
  const total = groups.reduce((sum, item) => sum + item.tokens, 0)
  if (!total) return null
  const rows: DonutDatum[] = groups.map((item, index) => ({
    key: `${index}-${item.name || unknownLabel}`,
    name: item.name || unknownLabel,
    tokens: item.tokens,
    requests: item.requests,
    percentage: item.tokens / total,
    colorIndex: index % 16,
  }))
  const threshold = thresholdPct > 0 ? thresholdPct / 100 : 0
  const members = threshold > 0 ? rows.filter(item => item.percentage < threshold) : []
  const visible = threshold > 0 ? rows.filter(item => item.percentage >= threshold) : [...rows]
  if (members.length && members.length < rows.length) {
    const tokens = members.reduce((sum, item) => sum + item.tokens, 0)
    const requests = members.reduce((sum, item) => sum + item.requests, 0)
    visible.push({
      key: 'donut-other',
      name: otherLabel(members.length),
      tokens,
      requests,
      percentage: tokens / total,
      colorIndex: -1,
      other: true,
      members,
    })
  }
  return { total, data: visible, rows, count: rows.length, mergedCount: visible.some(item => item.other) ? members.length : 0, otherLabel: otherLabel(members.length) }
}

/* ─── 模型 / 提供商合并规则（本机 localStorage 规则，纯函数部分） ─── */

export type MergeKind = 'model' | 'provider'
export type MergeRules = Record<string, string>

export function sanitizeMergeRules(raw: unknown): MergeRules {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const entries: [string, string][] = []
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const source = key.trim()
    const target = typeof value === 'string' ? value.trim() : ''
    if (!source || !target || source === target) continue
    entries.push([source, target])
  }
  const sources = new Set(entries.map(([source]) => source))
  const clean: MergeRules = {}
  for (const [source, target] of entries) {
    if (sources.has(target)) continue
    clean[source] = target
  }
  return clean
}

function mergeKeyOf(kind: MergeKind, item: ReportGroup): string {
  return kind === 'model'
    ? String(item.model ?? item.id ?? item.label ?? '').trim()
    : String(item.id ?? '').trim()
}

export function mergeLabelOf(kind: MergeKind, item: ReportGroup, unknownLabel: string): string {
  if (kind === 'model') return String(item.model ?? item.id ?? item.label ?? '').trim() || unknownLabel
  const label = String(item.label ?? '').trim()
  return label || String(item.id ?? '').trim() || unknownLabel
}

/** 合并仅作用于展示：按 Token 降序重排，保留 mergedSources。 */
export function applyMergeRules(
  list: ReportGroup[] | undefined,
  rules: MergeRules,
  kind: MergeKind,
  unknownLabel: string,
): ReportGroup[] | undefined {
  if (!Array.isArray(list)) return undefined
  const clean = sanitizeMergeRules(rules)
  const buckets = new Map<string, ReportGroup & { mergedSources?: string[]; tokenSum: number }>()
  const order: string[] = []
  for (const item of list) {
    const key = mergeKeyOf(kind, item)
    const name = mergeLabelOf(kind, item, unknownLabel)
    const target = key && clean[key] ? clean[key] : name
    const merged = Boolean(key && clean[key])
    const tokens = amount(item.totalTokens ?? item.tokens)
    const existing = buckets.get(target)
    if (!existing) {
      order.push(target)
      buckets.set(target, {
        ...item,
        id: merged ? target : item.id,
        model: kind === 'model' ? target : item.model,
        label: kind === 'model' ? target : (merged ? target : item.label),
        totalTokens: tokens,
        tokens,
        requests: amount(item.requests),
        costUsd: amount(item.costUsd),
        unpricedRequests: amount(item.unpricedRequests),
        mergedSources: merged ? [name] : undefined,
        tokenSum: tokens,
      })
      continue
    }
    existing.totalTokens = amount(existing.totalTokens) + tokens
    existing.tokens = existing.totalTokens
    existing.requests = amount(existing.requests) + amount(item.requests)
    existing.costUsd = amount(existing.costUsd) + amount(item.costUsd)
    existing.unpricedRequests = amount(existing.unpricedRequests) + amount(item.unpricedRequests)
    existing.mergedSources = [...(existing.mergedSources || []), name]
  }
  return order
    .map(key => buckets.get(key)!)
    .map(({ tokenSum: _tokenSum, ...rest }) => rest)
    .sort((left, right) => (amount(right.totalTokens) - amount(left.totalTokens)) || mergeKeyOf(kind, left).localeCompare(mergeKeyOf(kind, right)))
}

export type MergeOption = { key: string; label: string; tokens: number }

export function mergeOptions(list: ReportGroup[] | undefined, kind: MergeKind, unknownLabel: string): MergeOption[] {
  return (Array.isArray(list) ? list : [])
    .map(item => ({
      key: mergeKeyOf(kind, item),
      label: mergeLabelOf(kind, item, unknownLabel),
      tokens: amount(item.totalTokens ?? item.tokens),
    }))
    .filter(item => item.key && item.tokens > 0)
    .sort((left, right) => right.tokens - left.tokens)
}

/* ─── 热力图 ─── */

export type HeatMetric = 'tokens' | 'requests' | 'cost'
export type HeatGranularity = 'auto' | 'day' | 'week' | 'month'

export type HeatCell = {
  key: string
  date: string
  requests: number
  tokens: number
  costUsd: number
  value: number
  level: 0 | 1 | 2 | 3 | 4
  future?: boolean
}

const HEAT_STEPS = [1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]

function heatStepFloor(value: number): number {
  if (!(value > 0)) return 1
  const pow = 10 ** Math.floor(Math.log10(value))
  const norm = value / pow
  let best = 1
  for (const item of HEAT_STEPS) if (item <= norm + 1e-9) best = item
  return best * pow
}

/** 四档阈值（与桌面 report-charts.heatLevelsFor 同口径）。 */
export function heatLevelsFor(peak: number): number[] {
  if (!(peak > 0)) return [0, 1, 2, 3, Infinity]
  const step = Math.max(1, heatStepFloor(peak / 4))
  return [0, step, step * 2, step * 3, Infinity]
}

export function heatMetricOf(metric: HeatMetric, item: { requests?: number; tokens?: number; costUsd?: number }): number {
  if (metric === 'requests') return amount(item.requests)
  if (metric === 'cost') return amount(item.costUsd)
  return amount(item.tokens)
}

export function heatLevelOf(value: number, thresholds: number[]): 0 | 1 | 2 | 3 | 4 {
  if (!(value > 0)) return 0
  for (let index = 1; index < thresholds.length; index += 1) {
    if (value <= thresholds[index]) return index as 1 | 2 | 3 | 4
  }
  return 4
}

function quantize(value: number, max: number): 0 | 1 | 2 | 3 | 4 {
  if (!(value > 0) || !(max > 0)) return 0
  return Math.min(4, Math.max(1, Math.ceil((value / max) * 4))) as 1 | 2 | 3 | 4
}

function parseYmd(text: string | undefined): Date | null {
  const match = String(text ?? '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!match) return null
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12, 0, 0, 0)
}

function dayOfYear(date: Date): number {
  const start = new Date(date.getFullYear(), 0, 1, 12, 0, 0, 0)
  return Math.floor((date.getTime() - start.getTime()) / 86_400_000)
}

export type HeatGrid = {
  cols: number
  cells: (HeatCell | null)[]
  thresholds: number[]
}

/** 按天热力图：列 = 周（周一在上），行 = 7 天，返回列主序数组。 */
export function buildDayHeatmap(days: HeatmapDay[] | undefined, metric: HeatMetric): HeatGrid | null {
  const list = (Array.isArray(days) ? days : []).filter(day => parseYmd(day.date))
  if (!list.length) return null
  const first = parseYmd(list[0].date)!
  const pad = (first.getDay() + 6) % 7
  const thresholds = heatLevelsFor(list.reduce((max, day) => Math.max(max, heatMetricOf(metric, day)), 0))
  const raw: (HeatCell | null)[] = new Array(pad).fill(null)
  for (const day of list) {
    const date = String(day.date || '')
    const requests = amount(day.requests)
    const tokens = amount(day.tokens)
    const costUsd = amount(day.costUsd)
    const value = heatMetricOf(metric, { requests, tokens, costUsd })
    raw.push({
      key: date,
      date,
      requests,
      tokens,
      costUsd,
      value,
      level: heatLevelOf(value, thresholds),
    })
  }
  const cols = Math.ceil(raw.length / 7)
  while (raw.length < cols * 7) raw.push(null)
  return { cols, cells: raw, thresholds }
}

export type HeatMatrixRow = { year: number; cells: HeatCell[] }

export function buildWeekMatrix(
  weeks: HeatmapWeek[] | undefined,
  metric: HeatMetric,
  currentYear: number,
  currentWeek: number,
): HeatMatrixRow[] {
  const source = Array.isArray(weeks) ? weeks : []
  if (!source.length) return []
  const map = new Map<string, { requests: number; tokens: number; costUsd: number }>()
  const years = new Set<number>([currentYear])
  for (const item of source) {
    const year = Number(item.year)
    const week = Math.min(52, Math.max(1, Number(item.week)))
    if (!Number.isFinite(year) || year < 2000) continue
    years.add(year)
    const key = `${year}-${week}`
    const prev = map.get(key) || { requests: 0, tokens: 0, costUsd: 0 }
    prev.requests += amount(item.requests)
    prev.tokens += amount(item.tokens)
    prev.costUsd += amount(item.costUsd)
    map.set(key, prev)
  }
  const sorted = [...years].sort((a, b) => a - b)
  let max = 0
  for (const entry of map.values()) max = Math.max(max, heatMetricOf(metric, entry))
  return sorted.map(year => {
    const cells: HeatCell[] = []
    for (let week = 1; week <= 52; week += 1) {
      const value = map.get(`${year}-${week}`) || { requests: 0, tokens: 0, costUsd: 0 }
      const future = year > currentYear || (year === currentYear && week > currentWeek)
      const metricValue = heatMetricOf(metric, value)
      cells.push({
        key: `${year}-W${String(week).padStart(2, '0')}`,
        date: `${year}-W${String(week).padStart(2, '0')}`,
        ...value,
        value: metricValue,
        level: future ? 0 : quantize(metricValue, max),
        future,
      })
    }
    return { year, cells }
  })
}

export function buildMonthMatrix(
  months: HeatmapMonth[] | undefined,
  metric: HeatMetric,
  currentYear: number,
  currentMonth: number,
): HeatMatrixRow[] {
  const source = Array.isArray(months) ? months : []
  if (!source.length) return []
  const map = new Map<string, { requests: number; tokens: number; costUsd: number }>()
  const years = new Set<number>([currentYear])
  for (const item of source) {
    const year = Number(item.year)
    const month = Math.min(12, Math.max(1, Number(item.month)))
    if (!Number.isFinite(year) || year < 2000) continue
    years.add(year)
    const key = `${year}-${month}`
    const prev = map.get(key) || { requests: 0, tokens: 0, costUsd: 0 }
    prev.requests += amount(item.requests)
    prev.tokens += amount(item.tokens)
    prev.costUsd += amount(item.costUsd)
    map.set(key, prev)
  }
  const sorted = [...years].sort((a, b) => a - b)
  let max = 0
  for (const entry of map.values()) max = Math.max(max, heatMetricOf(metric, entry))
  return sorted.map(year => {
    const cells: HeatCell[] = []
    for (let month = 1; month <= 12; month += 1) {
      const value = map.get(`${year}-${month}`) || { requests: 0, tokens: 0, costUsd: 0 }
      const future = year > currentYear || (year === currentYear && month > currentMonth)
      const metricValue = heatMetricOf(metric, value)
      cells.push({
        key: `${year}-${String(month).padStart(2, '0')}`,
        date: `${year}-${String(month).padStart(2, '0')}`,
        ...value,
        value: metricValue,
        level: future ? 0 : quantize(metricValue, max),
        future,
      })
    }
    return { year, cells }
  })
}

/** 当前本地日期在年内的周号（1..52，与桌面活动面板同口径）。 */
export function weekOfYear(date: Date): number {
  return Math.min(52, Math.floor(dayOfYear(date) / 7) + 1)
}

/** 周/月矩阵缺失时从 heatmap 日表兜底聚合（旧后端兼容）。 */
export function weeksFromHeatmap(days: HeatmapDay[] | undefined): HeatmapWeek[] {
  const out: HeatmapWeek[] = []
  for (const day of Array.isArray(days) ? days : []) {
    const date = parseYmd(day.date)
    if (!date) continue
    const requests = amount(day.requests)
    const tokens = amount(day.tokens)
    const costUsd = amount(day.costUsd)
    if (!requests && !tokens && !costUsd) continue
    out.push({ year: date.getFullYear(), week: weekOfYear(date), requests, tokens, costUsd })
  }
  return out
}

export function monthsFromHeatmap(days: HeatmapDay[] | undefined): HeatmapMonth[] {
  const out: HeatmapMonth[] = []
  for (const day of Array.isArray(days) ? days : []) {
    const date = parseYmd(day.date)
    if (!date) continue
    const requests = amount(day.requests)
    const tokens = amount(day.tokens)
    const costUsd = amount(day.costUsd)
    if (!requests && !tokens && !costUsd) continue
    out.push({ year: date.getFullYear(), month: date.getMonth() + 1, requests, tokens, costUsd })
  }
  return out
}

/* ─── 缓存命中率与近 24h 趋势 ─── */

export type CacheRateCell = {
  key: 'last10m' | 'last1h' | 'last24h' | 'last7d'
  rate: number | null
  hasInput: boolean
  hitTokens: number
  inputTokens: number
}

export const CACHE_WINDOW_KEYS: readonly CacheRateCell['key'][] = ['last10m', 'last1h', 'last24h', 'last7d']

export function cacheRateCells(rates: Record<string, CacheRateWindow> | undefined): CacheRateCell[] {
  const data = rates || {}
  return CACHE_WINDOW_KEYS.map(key => {
    const item = data[key] || {}
    const input = amount(item.inputTokens)
    const hit = amount(item.hitTokens)
    const rate = input > 0 && typeof item.rate === 'number' && Number.isFinite(item.rate) ? item.rate : null
    return { key, rate, hasInput: input > 0, hitTokens: hit, inputTokens: input }
  })
}

export type CacheTrendPoint = { hour: string; rate: number | null; tokens: number | null; speed: number | null }
export type CacheTrendStats = {
  latestRate: number | null
  overallRate: number | null
  totalTokens: number
  requests: number | null
  avgSpeed: number | null
  points: CacheTrendPoint[]
  hasHours: boolean
}

export function cacheTrendStats(hours: ReportHour[] | undefined): CacheTrendStats {
  const list = Array.isArray(hours) ? hours : []
  const totals = sumUsage(list.map(hour => ({
    ...hour,
    promptTokens: hour.inputTokens,
    cacheReadTokens: hour.hitTokens,
  })))
  const input = amount(totals.promptTokens)
  const cached = amount(totals.cacheReadTokens)
  const latest = list[list.length - 1]
  const hasRequests = list.length > 0 && list.every(hour => typeof hour.requests === 'number')
  const speedTokens = list.reduce((sum, hour) => sum + amount(hour.speedDecodeTokens), 0)
  const speedMs = list.reduce((sum, hour) => sum + amount(hour.speedDecodeMs), 0)
  const avgSpeed = speedTokens > 0 && speedMs > 0 ? (speedTokens * 1000) / speedMs : null
  const points: CacheTrendPoint[] = list.map(hour => {
    const inputTokens = amount(hour.inputTokens)
    const hitTokens = amount(hour.hitTokens)
    const used = inputTokens > 0
    const rawSpeed = measured(hour.tokensPerSec)
    const decodeTokens = amount(hour.speedDecodeTokens)
    const decodeMs = amount(hour.speedDecodeMs)
    const speed = rawSpeed !== null && rawSpeed > 0
      ? rawSpeed
      : decodeTokens > 0 && decodeMs > 0
        ? Math.round((decodeTokens * 1000 / decodeMs) * 10) / 10
        : null
    return {
      hour: String(hour.hour || ''),
      rate: used ? amount(hour.rate) : null,
      tokens: used ? amount(hour.totalTokens) : null,
      speed,
    }
  })
  return {
    latestRate: latest?.inputTokens ? amount(latest.rate) : null,
    overallRate: input > 0 ? cached / input : null,
    totalTokens: amount(totals.totalTokens),
    requests: hasRequests ? amount(totals.requests) : null,
    avgSpeed,
    points,
    hasHours: list.length > 0,
  }
}

/* ─── 用量趋势 ─── */

export type TrendDimension = 'models' | 'clients' | 'apiKeys'
export type TrendMetric = 'tokens' | 'requests'

export type TrendOption = { id: string; label: string; tokens: number; requests: number }
export type TrendRow = {
  date: string
  value: number
  tokens: number
  requests: number
  costUsd: number
  successRate: number | null
}
export type TrendView = {
  rows: TrendRow[]
  options: TrendOption[]
  total: number
  average: number
  totalTokens: number
  totalRequests: number
  totalCostUsd: number
  successRate: number | null
  hasData: boolean
}

function trendIdentity(dimension: TrendDimension, row: ReportSlice): string {
  if (dimension === 'apiKeys') return String(row.filterValue || row.id || '__unknown__')
  if (dimension === 'clients') return String(row.id || '__unknown__')
  return String(row.model || row.id || '__unknown__')
}

function trendGroupIdentity(dimension: TrendDimension, row: ReportGroup): string {
  if (dimension === 'apiKeys') return String(row.filterValue || row.id || 'unknown')
  if (dimension === 'clients') return String(row.id || '__unknown__')
  return String(row.model || row.id || '__unknown__')
}

export function dailyTrendView(
  summary: ReportSummary | null,
  dimension: TrendDimension,
  metric: TrendMetric,
  selected: string,
  unknownLabels: { model: string; client: string; apiKey: string },
): TrendView {
  const days = Array.isArray(summary?.dailyTrend) ? summary.dailyTrend! : []
  const groupKey = dimension === 'models' ? 'models' : dimension === 'clients' ? 'clients' : 'apiKeys'
  const group = (summary?.[groupKey] as ReportGroup[] | undefined) || []
  const names = new Map<string, string>()
  const totals = new Map<string, { tokens: number; requests: number }>()
  const unknownOf = dimension === 'models' ? unknownLabels.model : dimension === 'clients' ? unknownLabels.client : unknownLabels.apiKey
  const fallbackName = (id: string, row?: ReportSlice): string => {
    if (id === '__unknown__' || id === 'unknown') return unknownOf
    if (dimension === 'apiKeys') {
      if (row?.source === 'none') return 'none'
      if (id === 'env') return 'env'
      if (id === 'local_direct') return 'local_direct'
      if (!row) return unknownOf
    }
    return String(row?.label || row?.model || row?.id || id || unknownOf)
  }
  for (const row of group) {
    const id = trendGroupIdentity(dimension, row)
    names.set(id, dimension === 'models'
      ? String(row.label || row.model || row.id || unknownOf)
      : String(row.label || row.id || unknownOf))
  }
  const rows: TrendRow[] = days.map(day => {
    const slices = (day[dimension] || []) as ReportSlice[]
    const resolved = slices.map(item => {
      const id = trendIdentity(dimension, item)
      if (!names.has(id)) names.set(id, fallbackName(id, item))
      const tokens = amount(item.tokens ?? item.totalTokens)
      const requests = amount(item.requests)
      const prev = totals.get(id) || { tokens: 0, requests: 0 }
      prev.tokens += tokens
      prev.requests += requests
      totals.set(id, prev)
      return { id, tokens, requests }
    })
    const matched = selected === '__all__' || selected === ''
      ? resolved
      : resolved.filter(item => item.id === selected)
    const tokens = matched.reduce((sum, item) => sum + item.tokens, 0)
    const requests = matched.reduce((sum, item) => sum + item.requests, 0)
    const dayTokens = amount(day.tokens)
    const dayRequests = amount(day.requests)
    const effectiveTokens = selected === '__all__' || selected === '' ? dayTokens : tokens
    const effectiveRequests = selected === '__all__' || selected === '' ? dayRequests : requests
    return {
      date: String(day.date || ''),
      value: metric === 'tokens' ? effectiveTokens : effectiveRequests,
      tokens: effectiveTokens,
      requests: effectiveRequests,
      costUsd: amount(day.costUsd),
      successRate: typeof day.successRate === 'number' && Number.isFinite(day.successRate) ? day.successRate : null,
    }
  })
  const options: TrendOption[] = [...names.entries()]
    .map(([id, label]) => ({ id, label: label || unknownOf, tokens: totals.get(id)?.tokens || 0, requests: totals.get(id)?.requests || 0 }))
    .filter(item => item.tokens > 0 || item.requests > 0)
    .sort((left, right) => right.tokens - left.tokens || right.requests - left.requests || left.id.localeCompare(right.id))
  const used = selected === '__all__' || selected === '' ? rows : rows
  const totalValue = used.reduce((sum, row) => sum + row.value, 0)
  const totalTokens = used.reduce((sum, row) => sum + row.tokens, 0)
  const totalRequests = used.reduce((sum, row) => sum + row.requests, 0)
  const rateRows = used.filter(row => row.successRate !== null)
  const successRate = rateRows.length === used.length && used.length > 0 && totalRequests > 0
    ? rateRows.reduce((sum, row) => sum + (row.successRate || 0) * row.requests, 0) / totalRequests
    : null
  return {
    rows,
    options,
    total: totalValue,
    average: rows.length ? totalValue / rows.length : 0,
    totalTokens,
    totalRequests,
    totalCostUsd: used.reduce((sum, row) => sum + row.costUsd, 0),
    successRate,
    hasData: totalValue > 0,
  }
}

/* ─── 来源透视 ─── */

export type SourceKind = 'clients' | 'clientIps' | 'apiKeys'

export const SOURCE_KINDS: readonly SourceKind[] = ['clients', 'clientIps', 'apiKeys']

export function sourceIdentityKey(row: ReportGroup, kind: SourceKind): string {
  if (kind === 'apiKeys') return row.filterValue || row.id || 'unknown'
  if (kind === 'clientIps') return row.filterValue || row.id || '__unknown__'
  return row.id || '__unknown__'
}

export type SourceFallbackLabels = {
  unrecordedClient: string
  other: string
  unrecordedIp: string
  noAuth: string
  envKey: string
  localDirect: string
  historicalKey: string
  unnamed: string
}

export const DEFAULT_SOURCE_LABELS: SourceFallbackLabels = {
  unrecordedClient: '未记录客户端',
  other: '其它',
  unrecordedIp: '未记录 IP',
  noAuth: '免鉴权调用',
  envKey: '环境变量 Key',
  localDirect: '本机直连',
  historicalKey: '历史未记录 Key',
  unnamed: '未命名',
}

export function sourceName(row: ReportGroup, kind: SourceKind, labels: SourceFallbackLabels = DEFAULT_SOURCE_LABELS): string {
  if (kind === 'clients') {
    if (!row.id) return labels.unrecordedClient
    if (row.id === 'other') return labels.other
    return String(row.label || row.id)
  }
  if (kind === 'clientIps') {
    if (!row.id) return labels.unrecordedIp
    return String(row.label || row.id)
  }
  if (row.source === 'none') return labels.noAuth
  if (row.source === 'env') return labels.envKey
  if (row.source === 'local_direct') return labels.localDirect
  if (row.source !== 'key') return labels.historicalKey
  return String(row.label || row.id || labels.unnamed)
}

export type SourceRow = {
  key: string
  name: string
  requests: number
  tokens: number
  costUsd: number
  share: number
  percentText: string
  barWidth: number
  state?: 'enabled' | 'disabled' | 'deleted'
  source?: string
  row: ReportGroup
}

export function sourceRows(
  list: ReportGroup[] | undefined,
  kind: SourceKind,
  sort: 'tokens' | 'requests',
  labels: SourceFallbackLabels = DEFAULT_SOURCE_LABELS,
): SourceRow[] {
  const rows = (Array.isArray(list) ? list : [])
    .map(row => ({
      key: sourceIdentityKey(row, kind),
      name: sourceName(row, kind, labels),
      requests: amount(row.requests),
      tokens: amount(row.totalTokens ?? row.tokens),
      costUsd: amount(row.costUsd),
      state: row.state,
      source: row.source,
      row,
    }))
    .filter(row => row.requests > 0 || row.tokens > 0)
  const total = rows.reduce((sum, row) => sum + (sort === 'requests' ? row.requests : row.tokens), 0)
  return rows
    .sort((left, right) => {
      const main = sort === 'requests' ? left.requests - right.requests : left.tokens - right.tokens
      const other = sort === 'requests' ? left.tokens - right.tokens : left.requests - right.requests
      return main !== 0 ? -main : other !== 0 ? -other : left.key.localeCompare(right.key)
    })
    .map(row => {
      const metric = sort === 'requests' ? row.requests : row.tokens
      const ratio = total > 0 ? metric / total : 0
      return {
        ...row,
        share: ratio,
        percentText: `${(ratio * 100).toFixed(1)}%`,
        barWidth: Math.max(2, Math.min(100, ratio * 100)),
      }
    })
}

export type SourceDetailState =
  | { kind: 'none' }
  | { kind: 'unsupported' }
  | { kind: 'ready'; requests: number; tokens: number; costUsd: number; unpricedRequests: number; complete: boolean; models: ReportGroup[]; sub: { title: 'clients' | 'apiKeys' | null; rows: ReportGroup[] } }

/** 从 view=sourceDetail 响应中取出选中项的分布明细（clientDetail / apiKeyDetail）。 */
export function sourceDetailOf(
  summary: ReportSummary | null,
  kind: SourceKind,
  filterValue: string,
): SourceDetailState {
  if (kind === 'clientIps') return { kind: 'unsupported' }
  if (kind === 'clients') {
    const detail = summary?.clientDetail
    if (!detail || (detail.id && detail.id !== filterValue && filterValue !== '__unknown__')) return { kind: 'none' }
    const models = Array.isArray(detail.models) ? detail.models : []
    const apiKeys = Array.isArray(detail.apiKeys) ? detail.apiKeys : []
    return {
      kind: 'ready',
      requests: amount(detail.requests),
      tokens: amount(detail.totalTokens),
      costUsd: amount(detail.costUsd),
      unpricedRequests: amount(detail.unpricedRequests),
      complete: Boolean(detail.modelsComplete) && Boolean(detail.apiKeysComplete),
      models,
      sub: { title: 'apiKeys', rows: apiKeys },
    }
  }
  const detail = summary?.apiKeyDetail
  if (!detail || (detail.filterValue && detail.filterValue !== filterValue)) return { kind: 'none' }
  const models = Array.isArray(detail.models) ? detail.models : []
  const clients = Array.isArray(detail.clients) ? detail.clients : []
  return {
    kind: 'ready',
    requests: amount(detail.requests),
    tokens: amount(detail.totalTokens),
    costUsd: amount(detail.costUsd),
    unpricedRequests: amount(detail.unpricedRequests),
    complete: Boolean(detail.detailsComplete),
    models,
    sub: { title: 'clients', rows: clients },
  }
}

/* ─── 积分报表 ─── */

export function creditAccountShortLabel(label: string, id: string): string {
  return label === id && label.length > 16 ? `…${label.slice(-6)}` : label
}

function emptyCreditPoint(date: string): CreditPoint {
  return { date, value: null, resets: 0, partial: false }
}

/** 按天合并账号差分：partial 且无增量的日子不计入总量（不能当 0 也不能当有读数）。 */
export function creditByDay(accounts: ReportCreditAccount[]): Map<string, CreditPoint> {
  const points = new Map<string, CreditPoint>()
  for (const account of accounts) {
    for (const day of account.daily ?? []) {
      const point = points.get(day.date) ?? emptyCreditPoint(day.date)
      if (!day.partial || day.creditUsed > 0) point.value = (point.value ?? 0) + day.creditUsed
      point.partial = point.partial || day.partial
      point.resets += day.resets
      points.set(day.date, point)
    }
  }
  return points
}

export function creditDayStats(points: Map<string, CreditPoint>): {
  measured: number
  average: number | null
  peak: { date: string; value: number } | null
} {
  let measuredCount = 0
  let sum = 0
  let peak: { date: string; value: number } | null = null
  for (const { date, value } of points.values()) {
    if (value === null) continue
    measuredCount += 1
    sum += value
    if (!peak || value > peak.value || (value === peak.value && date < peak.date)) peak = { date, value }
  }
  return { measured: measuredCount, average: measuredCount ? sum / measuredCount : null, peak }
}

const DAY_MS = 86_400_000
export const CREDIT_DAYS_PER_PAGE = 30

/** 按服务端自然日标签分页（第 0 页是最近 30 天）；不按本机时区重新切日。 */
export function creditDayWindow(start: string, end: string, offset: number, points: Map<string, CreditPoint>): {
  rows: CreditPoint[]
  page: number
  pages: number
} {
  const first = Date.parse(`${start}T00:00:00Z`)
  const last = Date.parse(`${end}T00:00:00Z`)
  const count = (last - first) / DAY_MS + 1
  const pages = Number.isFinite(count) && count > 0 ? Math.ceil(count / CREDIT_DAYS_PER_PAGE) : 0
  const page = Math.max(0, Math.min(offset, pages - 1))
  const rows: CreditPoint[] = []
  if (pages > 0) {
    const right = last - page * CREDIT_DAYS_PER_PAGE * DAY_MS
    for (let ts = Math.max(first, right - (CREDIT_DAYS_PER_PAGE - 1) * DAY_MS); ts <= right; ts += DAY_MS) {
      const date = new Date(ts).toISOString().slice(0, 10)
      rows.push(points.get(date) ?? emptyCreditPoint(date))
    }
  }
  return { rows, page, pages }
}

export type CreditView = {
  accounts: ReportCreditAccount[]
  shown: ReportCreditAccount[]
  total: number
  shownShare: number
  max: number
  activeAccounts: number
  points: Map<string, CreditPoint>
  stats: { measured: number; average: number | null; peak: { date: string; value: number } | null }
  hasDaily: boolean
}

export function creditView(report: ReportCreditReport | null, count: number, selectedId: string | null, daily: boolean): CreditView {
  const accounts = Array.isArray(report?.accounts) ? [...report!.accounts].sort((a, b) => b.creditUsed - a.creditUsed) : []
  const total = amount(report?.totalCreditUsed)
  const shown = count > 0 ? accounts.slice(0, count) : accounts
  const selected = daily ? shown.find(row => row.id === selectedId) : undefined
  const points = creditByDay(daily ? (selected ? [selected] : accounts) : [])
  const stats = creditDayStats(points)
  const max = accounts[0]?.creditUsed ?? 0
  const shownShare = total > 0 ? shown.reduce((sum, row) => sum + row.creditUsed, 0) / total : 0
  return {
    accounts,
    shown,
    total,
    shownShare,
    max,
    activeAccounts: accounts.filter(row => row.creditUsed > 0).length,
    points,
    stats,
    hasDaily: accounts.some(row => Array.isArray(row.daily)),
  }
}

/* ─── 图表刻度辅助 ─── */

const STEP_LADDER = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]

function niceStep(value: number): number {
  if (!(value > 0)) return 1
  const pow = 10 ** Math.floor(Math.log10(value))
  const norm = value / pow
  const step = STEP_LADDER.find(item => item >= norm - 1e-9) ?? 10
  return step * pow
}

export function axisMax(peak: number): number {
  return niceStep(peak / 4) * 4
}

export function shortDate(value: string): string {
  const parts = String(value || '').split('-')
  if (parts.length < 3) return value
  return `${Number(parts[1])}/${Number(parts[2])}`
}

export function hourText(value: string): string {
  const time = String(value || '').slice(11, 13)
  return time ? `${time}:00` : '—'
}
