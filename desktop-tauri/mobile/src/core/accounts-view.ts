// N-05 账号列表视图能力（纯逻辑，无 React 依赖；node --test 直接可跑）。
//
// 覆盖：视图偏好（连接数 / 今日消耗 / 紧凑 / 分页大小 / 分组折叠）本地读写与归一、
// 连接数读数解析、用量快照里的今日消耗（dailyBurn）解析与展示文案、分组内上下移排序
// （把可见组内的相邻账号换算成整队重排所需的完整 queue 交换）。
//
// 与桌面 accounts-columns.ts / accounts-daily-burn.ts / accounts-queue-drag.ts 同口径；
// 移动端卡片没有列宽概念，列设置裁剪为两项显示开关 + 紧凑密度。

import { t } from './i18n'

export type AccountPageSize = 50 | 100 | 'all'
export const ACCOUNT_PAGE_SIZES: readonly AccountPageSize[] = [50, 100, 'all']

export const ACCOUNT_VIEW_STORAGE_KEY = 'agent2api.mobile.accountsView'

export type AccountViewPrefs = {
  pageSize: AccountPageSize
  showConnections: boolean
  showDailyBurn: boolean
  compact: boolean
  collapsedGroups: string[]
}

export const DEFAULT_ACCOUNT_VIEW_PREFS: AccountViewPrefs = {
  pageSize: 50,
  showConnections: true,
  showDailyBurn: true,
  compact: false,
  collapsedGroups: [],
}

export type PrefsStorage = {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

function objectOf(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function finiteNumber(value: unknown, fallback = 0): number {
  const num = Number(value)
  return Number.isFinite(num) ? num : fallback
}

/** 归一化任意来源的视图偏好：坏值回落默认，折叠组只保留去重后的小写 provider id。 */
export function normalizeAccountViewPrefs(raw: unknown): AccountViewPrefs {
  const data = objectOf(raw)
  if (!data) return { ...DEFAULT_ACCOUNT_VIEW_PREFS, collapsedGroups: [] }
  const sizeRaw = data.pageSize
  const pageSize: AccountPageSize = sizeRaw === 'all'
    ? 'all'
    : sizeRaw === 100 || Number(sizeRaw) === 100
      ? 100
      : 50
  const collapsedGroups = Array.isArray(data.collapsedGroups)
    ? [...new Set(
        data.collapsedGroups
          .filter((item): item is string => typeof item === 'string')
          .map(item => item.trim().toLowerCase())
          .filter(Boolean),
      )]
    : []
  return {
    pageSize,
    showConnections: data.showConnections !== false,
    showDailyBurn: data.showDailyBurn !== false,
    compact: data.compact === true,
    collapsedGroups,
  }
}

export function readAccountViewPrefs(storage?: PrefsStorage | null): AccountViewPrefs {
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null)
  if (!store) return normalizeAccountViewPrefs(null)
  try {
    const raw = store.getItem(ACCOUNT_VIEW_STORAGE_KEY)
    if (!raw) return normalizeAccountViewPrefs(null)
    return normalizeAccountViewPrefs(JSON.parse(raw))
  } catch {
    return normalizeAccountViewPrefs(null)
  }
}

export function saveAccountViewPrefs(prefs: AccountViewPrefs, storage?: PrefsStorage | null): void {
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null)
  if (!store) return
  try {
    store.setItem(ACCOUNT_VIEW_STORAGE_KEY, JSON.stringify(normalizeAccountViewPrefs(prefs)))
  } catch {
    /* 存储不可用时保持内存态 */
  }
}

/** 服务端单页上限是 200（accounts_list.rs page_size.clamp(1, 200)）；「全部」按 200 分页拉完。 */
export function queryPageSizeOf(prefs: Pick<AccountViewPrefs, 'pageSize'>): number {
  return prefs.pageSize === 'all' ? 200 : prefs.pageSize
}

export function isAllPageSize(prefs: Pick<AccountViewPrefs, 'pageSize'>): boolean {
  return prefs.pageSize === 'all'
}

/** 折叠 / 展开一个 provider 分组，返回新的折叠列表。 */
export function updateCollapsedGroup(
  collapsed: readonly string[],
  provider: string,
  collapsedNow?: boolean,
): string[] {
  const key = provider.trim().toLowerCase()
  if (!key) return [...collapsed]
  const has = collapsed.includes(key)
  const want = collapsedNow ?? !has
  if (want === has) return [...collapsed]
  return want ? [...collapsed, key] : collapsed.filter(item => item !== key)
}

/** 解析 GET /api/accounts/connections 的 `{ counts: { id: n } }`，只保留正整数。 */
export function parseConnectionCounts(raw: unknown): Record<string, number> {
  const data = objectOf(raw)
  const counts = objectOf(data?.counts ?? raw)
  const out: Record<string, number> = {}
  if (!counts) return out
  for (const [id, value] of Object.entries(counts)) {
    const num = Number(value)
    if (!id || !Number.isFinite(num) || num <= 0) continue
    out[id] = Math.floor(num)
  }
  return out
}

/* ─── 今日消耗（dailyBurn，来自 /api/accounts/usage/snapshot） ─── */

export type DailyBurnSampleKind = 'first' | 'burn' | 'gain' | 'reset' | 'unchanged'

export type DailyBurnSample = {
  at: number
  kind: DailyBurnSampleKind
  delta?: number
  balance: number
}

export type DailyBurnSummary = {
  status: 'normal' | 'sampling'
  used: number
  added: number
  resets: number
  unit: string
  firstAt: number
  firstBalance: number
  currentAt: number
  currentBalance: number
  samples: DailyBurnSample[]
}

function parseDailyBurnSample(raw: unknown): DailyBurnSample | null {
  const item = objectOf(raw)
  if (!item) return null
  const at = finiteNumber(item.at, 0)
  const balance = finiteNumber(item.balance, Number.NaN)
  const kind = String(item.kind || '') as DailyBurnSampleKind
  if (at <= 0 || !Number.isFinite(balance)) return null
  if (kind !== 'first' && kind !== 'burn' && kind !== 'gain' && kind !== 'reset' && kind !== 'unchanged') {
    return null
  }
  const deltaRaw = item.delta
  const delta = deltaRaw === undefined || deltaRaw === null ? undefined : finiteNumber(deltaRaw, Number.NaN)
  return {
    at,
    kind,
    balance,
    delta: delta !== undefined && Number.isFinite(delta) ? delta : undefined,
  }
}

export function parseDailyBurnSummary(raw: unknown): DailyBurnSummary | null {
  const item = objectOf(raw)
  if (!item) return null
  const status = item.status === 'sampling' ? 'sampling' : item.status === 'normal' ? 'normal' : null
  if (!status) return null
  const samples = Array.isArray(item.samples)
    ? item.samples.map(parseDailyBurnSample).filter((row): row is DailyBurnSample => row !== null)
    : []
  return {
    status,
    used: Math.max(0, finiteNumber(item.used, 0)),
    added: Math.max(0, finiteNumber(item.added, 0)),
    resets: Math.max(0, Math.round(finiteNumber(item.resets, 0))),
    unit: String(item.unit || '').trim(),
    firstAt: finiteNumber(item.firstAt, 0),
    firstBalance: finiteNumber(item.firstBalance, 0),
    currentAt: finiteNumber(item.currentAt, 0),
    currentBalance: finiteNumber(item.currentBalance, 0),
    samples,
  }
}

export function parseDailyBurnSnapshot(raw: unknown): {
  dailyBurn: Record<string, DailyBurnSummary>
  dailyBurnRev: number
} {
  const data = objectOf(raw)
  const payload = objectOf(data?.dailyBurn)
  const dailyBurn: Record<string, DailyBurnSummary> = {}
  if (payload) {
    for (const [id, value] of Object.entries(payload)) {
      const parsed = parseDailyBurnSummary(value)
      if (parsed) dailyBurn[id] = parsed
    }
  }
  return { dailyBurn, dailyBurnRev: finiteNumber(data?.dailyBurnRev, 0) }
}

/** 数值展示：最多两位小数，去掉多余的 0（与桌面 numberText 同口径的轻量版）。 */
export function burnNumberText(value: number): string {
  if (!Number.isFinite(value)) return '0'
  const rounded = Number(value.toFixed(2))
  return rounded.toLocaleString('en-US', { maximumFractionDigits: 2 })
}

export function dailyBurnChipText(summary: DailyBurnSummary): string {
  if (summary.status === 'sampling') return t('今日消耗 采样中')
  const unit = summary.unit ? ` ${summary.unit}` : ''
  if (summary.used > 0) {
    return t('今日消耗 -{value}{unit}', { value: burnNumberText(summary.used), unit })
  }
  return t('今日消耗 0{unit}', { unit })
}

export function dailyBurnSampleLabel(kind: DailyBurnSampleKind): string {
  switch (kind) {
    case 'first': return t('今日首次采样')
    case 'burn': return t('余额下降')
    case 'gain': return t('余额入账')
    case 'reset': return t('套餐到期或重置')
    default: return t('最近一次核对')
  }
}

/* ─── 排序（POST /api/accounts/reorder 需要完整可见队列） ─── */

/** 组内可见列表里，accountId 的上 / 下一个邻位账号；到边界返回 null。 */
export function groupAdjacentId(
  groupVisibleIds: readonly string[],
  accountId: string,
  direction: 'up' | 'down',
): string | null {
  const index = groupVisibleIds.indexOf(accountId)
  if (index < 0) return null
  const next = index + (direction === 'up' ? -1 : 1)
  if (next < 0 || next >= groupVisibleIds.length) return null
  return groupVisibleIds[next]
}

/** 在完整队列里交换两个账号的位置；任一 id 不在队列里返回 null。 */
export function swapInQueue(queue: readonly string[], accountId: string, neighborId: string): string[] | null {
  const a = queue.indexOf(accountId)
  const b = queue.indexOf(neighborId)
  if (a < 0 || b < 0 || a === b) return null
  const next = [...queue]
  next[a] = neighborId
  next[b] = accountId
  return next
}

/**
 * 组内上移 / 下移：在 groupVisibleIds（当前分组里实际显示的顺序）找邻位，
 * 再在 queue（GET /api/accounts 返回的全部可见账号顺序）里交换两者席位。
 * 这样筛选 / 分页 / 折叠状态下移动的仍是完整可见队列的合法排列。
 */
export function moveInGroupQueue(
  queue: readonly string[],
  groupVisibleIds: readonly string[],
  accountId: string,
  direction: 'up' | 'down',
): string[] | null {
  const neighbor = groupAdjacentId(groupVisibleIds, accountId, direction)
  if (!neighbor) return null
  return swapInQueue(queue, accountId, neighbor)
}
