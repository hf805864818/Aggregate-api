/**
 * 日志筛选（G-07）纯逻辑：级别（最低级别）、关键字、时间范围 → `/api/logs` 查询参数。
 * 时间口径与桌面 `ui-shared/date-range.ts` 一致（本地时区自然日）。
 */

export type LogLevelFilter = 'all' | 'info' | 'warn' | 'error'
export type LogTimePreset = 'today' | 'yesterday' | '7' | '30' | 'month' | 'all' | 'custom'

export const LOG_TIME_PRESETS: readonly LogTimePreset[] = ['today', 'yesterday', '7', '30', 'month', 'all', 'custom']

export type LogFilterState = {
  level: LogLevelFilter
  keyword: string
  preset: LogTimePreset
  customStart: string
  customEnd: string
}

export const DEFAULT_LOG_FILTERS: LogFilterState = {
  level: 'all',
  keyword: '',
  preset: 'all',
  customStart: '',
  customEnd: '',
}

export function dayKey(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export function isDayKey(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const [year, month, day] = value.split('-').map(Number)
  const date = new Date(0)
  date.setFullYear(year, month - 1, day)
  date.setHours(0, 0, 0, 0)
  return dayKey(date) === value
}

function startOfLocalDay(year: number, monthIndex: number, day: number): number {
  return new Date(year, monthIndex, day, 0, 0, 0, 0).getTime()
}

function parseDayKey(value: string): { year: number; month: number; day: number } | null {
  if (!isDayKey(value)) return null
  const [year, month, day] = value.split('-').map(Number)
  return { year, month: month - 1, day }
}

/**
 * 解析时间范围到 [start, end) 毫秒；无法解析的自定义日期按无边界处理。
 * 空区间（start > end）时返回无边界，避免把查询变成恒假。
 */
export function resolveLogTimeRange(
  preset: LogTimePreset,
  customStart: string,
  customEnd: string,
  now = Date.now(),
): { start?: number; end?: number } {
  if (preset === 'all') return {}
  const current = new Date(now)
  const todayStart = startOfLocalDay(current.getFullYear(), current.getMonth(), current.getDate())
  const nextDay = (ms: number, days: number) => {
    const d = new Date(ms)
    return startOfLocalDay(d.getFullYear(), d.getMonth(), d.getDate() + days)
  }
  if (preset === 'today') return { start: todayStart, end: nextDay(todayStart, 1) }
  if (preset === 'yesterday') {
    const start = nextDay(todayStart, -1)
    return { start, end: todayStart }
  }
  if (preset === '7' || preset === '30') {
    const days = Number(preset)
    return { start: nextDay(todayStart, -(days - 1)), end: nextDay(todayStart, 1) }
  }
  if (preset === 'month') {
    const start = startOfLocalDay(current.getFullYear(), current.getMonth(), 1)
    return { start, end: nextDay(todayStart, 1) }
  }
  // custom
  const s = parseDayKey(customStart)
  const e = parseDayKey(customEnd)
  const start = s ? startOfLocalDay(s.year, s.month, s.day) : undefined
  const end = e ? startOfLocalDay(e.year, e.month, e.day + 1) : undefined
  if (start !== undefined && end !== undefined && start >= end) return {}
  const out: { start?: number; end?: number } = {}
  if (start !== undefined) out.start = start
  if (end !== undefined) out.end = end
  return out
}

export function buildLogQuery(
  filters: LogFilterState,
  options: { limit?: number; offset?: number } = {},
  now = Date.now(),
): string {
  const query = new URLSearchParams()
  query.set('limit', String(options.limit || 60))
  if (options.offset) query.set('offset', String(options.offset))
  if (filters.level && filters.level !== 'all') query.set('level', filters.level)
  const keyword = filters.keyword.trim()
  if (keyword) query.set('keyword', keyword)
  const range = resolveLogTimeRange(filters.preset, filters.customStart, filters.customEnd, now)
  if (range.start !== undefined) query.set('start', String(range.start))
  if (range.end !== undefined) query.set('end', String(range.end))
  return query.toString()
}

/** 是否存在会让服务端进入过滤分支的条件（用于清空时决定 all=1 还是按筛选删除）。 */
export function hasServerLogFilters(filters: LogFilterState, now = Date.now()): boolean {
  if (filters.level && filters.level !== 'all') return true
  if (filters.keyword.trim()) return true
  const range = resolveLogTimeRange(filters.preset, filters.customStart, filters.customEnd, now)
  return range.start !== undefined || range.end !== undefined
}

export function clearLogQuery(filters: LogFilterState, now = Date.now()): string {
  if (!hasServerLogFilters(filters, now)) return new URLSearchParams({ all: '1' }).toString()
  const query = new URLSearchParams()
  if (filters.level && filters.level !== 'all') query.set('level', filters.level)
  const keyword = filters.keyword.trim()
  if (keyword) query.set('keyword', keyword)
  const range = resolveLogTimeRange(filters.preset, filters.customStart, filters.customEnd, now)
  if (range.start !== undefined) query.set('start', String(range.start))
  if (range.end !== undefined) query.set('end', String(range.end))
  query.set('all', '1')
  return query.toString()
}

export function activeLogFilterCount(filters: LogFilterState): number {
  let count = 0
  if (filters.level !== 'all') count += 1
  if (filters.keyword.trim()) count += 1
  if (filters.preset !== 'all') count += 1
  return count
}

const STORAGE_KEY = 'agent2api.mobile.logFilters'

export function normalizeLogFilters(raw: unknown): LogFilterState {
  const value = (raw && typeof raw === 'object' ? raw : {}) as Partial<LogFilterState>
  const level: LogLevelFilter = value.level === 'info' || value.level === 'warn' || value.level === 'error' ? value.level : 'all'
  const preset: LogTimePreset = LOG_TIME_PRESETS.includes(value.preset as LogTimePreset) ? (value.preset as LogTimePreset) : 'all'
  const customStart = typeof value.customStart === 'string' && isDayKey(value.customStart) ? value.customStart : ''
  const customEnd = typeof value.customEnd === 'string' && isDayKey(value.customEnd) ? value.customEnd : ''
  return {
    level,
    keyword: typeof value.keyword === 'string' ? value.keyword : '',
    preset,
    customStart,
    customEnd,
  }
}

export function readLogFilters(): LogFilterState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return { ...DEFAULT_LOG_FILTERS }
    return normalizeLogFilters(JSON.parse(raw))
  } catch {
    return { ...DEFAULT_LOG_FILTERS }
  }
}

export function saveLogFilters(filters: LogFilterState): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(filters))
  } catch {
    // 存储不可用不影响当前筛选。
  }
}
