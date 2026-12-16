// G-16 账号用量 / 提供商特性的纯逻辑层（无 React 依赖；node --test 直接可跑）。
//
// 覆盖四块：
//  1. 用量窗口读数（S-122）：windows / modelQuotas 解析、重置倒计时与预计恢复时刻、
//     受限模型、满额提示、多窗口折叠提示、同额多笔附加读数折叠（folds，与桌面
//     accounts-usage-windows-data.ts / accounts-usage-folds-data.ts 同口径）。
//  2. 积分明细（S-123）：积分包 / 积分流水 / 已用完或过期分组 / 7 天内到期标记。
//  3. Codex 切号（S-127）与重置卡（S-128）：请求体构造、状态与推荐卡选择、到期文案。
//  4. ZCode 套餐明细入口（S-126）与 PlanChannel 判断（S-129 已在凭证卡实现）。

import { t } from './i18n'
import { formatUsageNumber } from './format'
import {
  creditPacksOf,
  snapshotReadingOf,
  usageModelQuotasOf,
  usageNumberOrNull,
  usageUnitLabel,
  usageWindowLabel,
  usageWindowView,
} from '../../../ui-shared/usage-readings'
import {
  creditExpiryLabel,
  creditExpiryUnitOf,
  expiringCreditOf,
  isCreditExpiringToday,
  type ExpiringCredit,
} from '../../../ui-shared/credit-expiry'
import type { PlanEntry } from '../../../ui-shared/checkin'

type UsageObject = Record<string, unknown>

function objectOf(value: unknown): UsageObject | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as UsageObject)
    : null
}

function validTimestamp(value: unknown): number | null {
  const num = usageNumberOrNull(value)
  return num !== null && num > 0 && num <= 8.64e15 ? num : null
}

/* ─── 1. 用量窗口（S-122） ─────────────────────────────────── */

export type WindowTone = 'ok' | 'warn' | 'muted'

export type UsageWindowReading = {
  id: string
  group: string
  label: string
  window: string
  windowCode: string
  view: string
  percent: number | null
  remaining: number | null
  percentText: string
  tone: WindowTone
  unlimited: boolean
  resetsAt: number | null
  expiresAt: number | null
  expiresAmount: number | null
  aside: boolean
  constrainedByModel: boolean
  modelResetsAt: number | null
}

export type ModelQuotaReading = {
  id: string
  name: string
  group: string
  window: string
  windowCode: string
  view: string
  percent: number | null
  percentText: string
  tone: WindowTone
  resetsAt: number | null
  modelPercent: number | null
  modelResetsAt: number | null
}

export type WindowGroup = { id: string; name: string; rows: UsageWindowReading[] }

export type TopResetSummary = { resetsAt: number; multiple: boolean }

const WINDOW_ORDER: Record<string, number> = {
  '5h': 0,
  daily: 1,
  weekly: 2,
  monthly: 3,
  mcp_daily: 4,
  mcp_weekly: 5,
  mcp_monthly: 6,
  mcp: 7,
}

function windowOrderRank(code: string): number {
  return WINDOW_ORDER[code.trim().toLowerCase()] ?? 8
}

export function windowLabelOf(code: string): string {
  switch (code.trim().toLowerCase()) {
    case '5h': return t('{n} 小时', { n: 5 })
    case 'weekly': return t('每周')
    case 'monthly': return t('每月')
    case 'daily': return t('每日')
    case 'mcp_monthly': return t('MCP 每月')
    case 'mcp_weekly': return t('MCP 每周')
    case 'mcp_daily': return t('MCP 每日')
    case 'mcp': return t('MCP 工具')
    default: return code.trim()
  }
}

export function compactDurationText(remainingMs: number): string {
  const totalMinutes = Math.max(1, Math.round(remainingMs / 60_000))
  if (totalMinutes < 60) return t('{n}分', { n: totalMinutes })
  const totalHours = Math.floor(totalMinutes / 60)
  const restMinutes = totalMinutes % 60
  if (totalHours < 24) {
    return restMinutes
      ? t('{h}时{m}分', { h: totalHours, m: restMinutes })
      : t('{h}小时', { h: totalHours })
  }
  const days = Math.floor(totalHours / 24)
  const restHours = totalHours % 24
  return restHours
    ? t('{d}天{h}时', { d: days, h: restHours })
    : t('{d}天', { d: days })
}

export function formatResetCountdown(
  resetsAt: number,
  now: number,
): { inline: string; short: string; verbose: string; overdue: boolean; imminent: boolean } {
  const diff = resetsAt - now
  if (diff <= 0) {
    return { inline: t('应已恢复'), short: t('应已恢复'), verbose: t('已过预计恢复时刻'), overdue: true, imminent: false }
  }
  if (diff < 60_000) {
    return { inline: t('即将恢复'), short: t('即将恢复'), verbose: t('不到 1 分钟后恢复'), overdue: false, imminent: true }
  }
  const duration = compactDurationText(diff)
  return {
    inline: duration,
    short: t('{time}后', { time: duration }),
    verbose: t('{time}后恢复', { time: duration }),
    overdue: false,
    imminent: false,
  }
}

function pad2(part: number): string {
  return String(part).padStart(2, '0')
}

/** 预计恢复时刻：MM-DD HH:mm（跨年带年份）。 */
export function exactResetLabel(resetsAt: number, now = Date.now()): string {
  const date = new Date(resetsAt)
  if (Number.isNaN(date.getTime())) return ''
  const md = `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`
  const hm = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`
  return date.getFullYear() === new Date(now).getFullYear()
    ? `${md} ${hm}`
    : `${date.getFullYear()}-${md} ${hm}`
}

/** MM-DD；跨年时带上年份。 */
export function shortDateLabel(ts: number, now: number): string {
  const target = new Date(ts)
  const pad = (value: number) => String(value).padStart(2, '0')
  const sameYear = target.getFullYear() === new Date(now).getFullYear()
  return `${sameYear ? '' : `${target.getFullYear()}-`}${pad(target.getMonth() + 1)}-${pad(target.getDate())}`
}

export function isShortWindowCode(code: string): boolean {
  return code === '5h' || code === 'daily'
}

export function isLongWindowCode(code: string): boolean {
  return code === 'weekly' || code === 'monthly'
}

export function isExhaustedRow(row: UsageWindowReading): boolean {
  if (row.unlimited) return false
  return (row.percent !== null && row.percent <= 0)
    || (row.remaining !== null && row.remaining <= 0)
}

export function isFullRow(row: UsageWindowReading): boolean {
  return row.unlimited || (row.percent !== null && row.percent >= 100)
}

function isLowRow(row: UsageWindowReading): boolean {
  if (row.aside || row.unlimited) return false
  return row.percent !== null ? row.percent < 20 : row.remaining !== null && row.remaining <= 0
}

export function groupWindowsOf(rows: readonly UsageWindowReading[]): WindowGroup[] {
  const groups = new Map<string, WindowGroup>()
  for (const row of rows) {
    const key = row.group || row.id
    let group = groups.get(key)
    if (!group) {
      group = { id: key, name: row.group, rows: [] }
      groups.set(key, group)
    }
    group.rows.push(row)
  }
  for (const group of groups.values()) {
    group.rows.sort((left, right) => windowOrderRank(left.windowCode) - windowOrderRank(right.windowCode))
  }
  return [...groups.values()]
}

export function usageModelQuotas(entry: UsageObject | null | undefined): ModelQuotaReading[] {
  return usageModelQuotasOf(entry).map(item => ({
    id: item.id,
    name: item.name,
    group: item.group,
    window: windowLabelOf(item.window),
    windowCode: item.window,
    view: usageWindowView(item.row, t, formatUsageNumber),
    percent: item.remainingPercent,
    percentText: item.remainingPercent !== null ? `${formatUsageNumber(item.remainingPercent)}%` : '',
    tone: item.remainingPercent === null ? 'muted' : item.remainingPercent < 20 ? 'warn' : 'ok',
    resetsAt: item.resetsAt,
    modelPercent: item.modelPercent,
    modelResetsAt: item.modelResetsAt,
  }))
}

/** 解析 `usage.windows`（与桌面 usageWindows 同口径；不依赖 DOM / 窗口）。 */
export function usageWindowsOf(entry: UsageObject | null | undefined, _now = Date.now()): UsageWindowReading[] {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return []
  const rows = Array.isArray(entry.windows) ? entry.windows : []
  const readings: UsageWindowReading[] = []
  for (const [index, value] of rows.entries()) {
    const row = objectOf(value)
    if (!row) continue
    const label = usageWindowLabel(row.label, t)
    const group = typeof row.group === 'string' ? row.group.trim() : ''
    const windowCode = typeof row.window === 'string' ? row.window.trim().toLowerCase() : ''
    const window = windowLabelOf(typeof row.window === 'string' ? row.window : '') || label
    if (!group && !window) continue
    const read = usageNumberOrNull(row.remainingPercent)
    const percent = read === null ? null : Math.max(0, Math.min(100, read))
    const unlimited = row.unlimited === true
    const onlyPercent = usageNumberOrNull(row.remaining) === null
      && usageNumberOrNull(row.limit) === null && !unlimited
    const constrainedByModel = row.constrainedByModel === true
    const tone: WindowTone = constrainedByModel && isLongWindowCode(windowCode)
      ? 'muted'
      : unlimited ? 'ok' : percent === null ? 'muted' : percent < 20 ? 'warn' : 'ok'
    readings.push({
      id: `${typeof row.key === 'string' ? row.key : [group, window].join('-')}-${index}`,
      group,
      label: label || [group, window].filter(Boolean).join(' · '),
      window,
      windowCode,
      view: usageWindowView(row, t, formatUsageNumber),
      percent,
      remaining: usageNumberOrNull(row.remaining),
      percentText: onlyPercent && percent !== null ? `${formatUsageNumber(percent)}%` : '',
      tone,
      unlimited,
      resetsAt: validTimestamp(row.resetsAt),
      expiresAt: validTimestamp(row.expiresAt),
      expiresAmount: usageNumberOrNull(row.expiresAmount),
      aside: row.aside === true,
      constrainedByModel,
      modelResetsAt: validTimestamp(row.modelResetsAt),
    })
  }
  return groupWindowsOf(readings).flatMap(group => group.rows)
}

/**
 * 顶栏 / 卡片「最快恢复」摘要：优先受限窗口的真实可恢复时刻；
 * 同组周/月窗口耗尽时短周期先重置也不能解除受限，以长周期恢复时刻为准。
 */
export function pickTopResetSummary(
  rows: readonly UsageWindowReading[],
  models: readonly ModelQuotaReading[],
  now: number,
): TopResetSummary | null {
  const exhaustedLongResetByGroup = new Map<string, number>()
  for (const row of rows) {
    if (row.aside || !isLongWindowCode(row.windowCode) || !isExhaustedRow(row)) continue
    if (row.resetsAt === null || row.resetsAt <= now) continue
    const prev = exhaustedLongResetByGroup.get(row.group)
    if (prev === undefined || row.resetsAt > prev) exhaustedLongResetByGroup.set(row.group, row.resetsAt)
  }
  const effectiveResets: number[] = []
  let lowWindowCount = 0
  for (const row of rows) {
    if (!isLowRow(row)) continue
    lowWindowCount++
    const blockedByLong = isShortWindowCode(row.windowCode) ? exhaustedLongResetByGroup.get(row.group) : undefined
    const modelReset = row.constrainedByModel && row.modelResetsAt !== null && row.modelResetsAt > now
      ? row.modelResetsAt
      : null
    const candidate = blockedByLong !== undefined
      ? blockedByLong
      : row.resetsAt !== null && row.resetsAt > now
        ? row.resetsAt
        : modelReset
    if (candidate !== null) effectiveResets.push(candidate)
  }
  if (effectiveResets.length) {
    const soonest = Math.min(...effectiveResets)
    const distinctTimes = new Set(effectiveResets.map(ts => Math.round(ts / 60_000)))
    return { resetsAt: soonest, multiple: lowWindowCount > 1 && distinctTimes.size > 1 }
  }
  const lowModelResets = models
    .filter(model => model.percent !== null && model.percent < 20 && model.resetsAt !== null && model.resetsAt > now)
    .map(model => model.resetsAt!)
  if (!lowModelResets.length) return null
  const distinctModelTimes = new Set(lowModelResets.map(ts => Math.round(ts / 60_000)))
  return { resetsAt: Math.min(...lowModelResets), multiple: distinctModelTimes.size > 1 }
}

/** 有效恢复时刻：受限的长窗口没有自身恢复时刻，短窗口改用模型恢复时刻。 */
export function effectiveWindowResetAt(row: UsageWindowReading): number | null {
  const isFull = isFullRow(row)
  if (row.constrainedByModel && isLongWindowCode(row.windowCode)) return null
  if (row.constrainedByModel && isShortWindowCode(row.windowCode)) return row.modelResetsAt
  return row.resetsAt !== null && !isFull ? row.resetsAt : null
}

/* ─── 折叠（同名多笔附加读数 / 主读数封顶） ─────────────────── */

export const FOLD_THRESHOLD = 2
export const INLINE_WINDOW_CAP = 4
const SOON_MS = 3 * 86_400_000

export type SupplementFold = { name: string; rows: UsageWindowReading[] }

export type UsageRowSplit = {
  primary: UsageWindowReading[]
  supplement: UsageWindowReading[]
  folds: SupplementFold[]
  inlineSupplement: UsageWindowReading[]
  grouped: boolean
  hiddenPrimary: UsageWindowReading[]
  hiddenIds: Set<string>
}

export function splitUsageRows(rows: readonly UsageWindowReading[]): UsageRowSplit {
  const primary = rows.filter(row => !row.aside)
  const supplement = rows.filter(row => row.aside)
  const grouped = primary.some(row => Boolean(row.group))
  const byName = new Map<string, UsageWindowReading[]>()
  for (const row of supplement) {
    const list = byName.get(row.window)
    if (list) list.push(row)
    else byName.set(row.window, [row])
  }
  const folds: SupplementFold[] = []
  for (const [name, list] of byName) {
    if (list.length >= FOLD_THRESHOLD) folds.push({ name, rows: list })
  }
  const hiddenPrimary = grouped ? [] : primary.slice(INLINE_WINDOW_CAP)
  const hiddenIds = new Set<string>()
  for (const fold of folds) for (const row of fold.rows) hiddenIds.add(row.id)
  for (const row of hiddenPrimary) hiddenIds.add(row.id)
  const foldedIds = new Set(folds.flatMap(fold => fold.rows.map(row => row.id)))
  return {
    primary,
    supplement,
    folds,
    inlineSupplement: supplement.filter(row => !foldedIds.has(row.id)),
    grouped,
    hiddenPrimary,
    hiddenIds,
  }
}

export type ExpiryHint = { at: number; amount: number | null; soon: boolean }

export function earliestExpiryOf(fold: SupplementFold, split: UsageRowSplit, now: number): ExpiryHint | null {
  const candidates: Array<{ at: number; amount: number | null }> = []
  for (const row of fold.rows) {
    if (row.expiresAt !== null && row.expiresAt > now) {
      candidates.push({ at: row.expiresAt, amount: row.expiresAmount ?? row.remaining })
    }
  }
  if (!candidates.length && split.folds.length === 1) {
    for (const row of split.primary) {
      if (row.expiresAt !== null && row.expiresAt > now) {
        candidates.push({ at: row.expiresAt, amount: row.expiresAmount })
      }
    }
  }
  if (!candidates.length) return null
  const soonest = candidates.reduce((left, right) => (right.at < left.at ? right : left))
  return { ...soonest, soon: soonest.at - now <= SOON_MS }
}

/** 同一到期日的几笔并成一行（展示串 `303 智点 · 12-08 到期` 惯例）。 */
export type GrantGroup = { date: string; values: string[]; unit: string; rows: UsageWindowReading[] }
export type GrantTimeline = { groups: GrantGroup[]; ordered: boolean }

const GRANT_VIEW_RE = /^([\d,]+(?:\.\d+)?)\s*(\S+?)\s*·\s*((?:\d{4}-)?\d{1,2}-\d{1,2}(?:\s+\d{1,2}:\d{2})?)\s*到期$/

export function grantPartsOf(view: string): { value: string; unit: string; date: string } | null {
  const match = GRANT_VIEW_RE.exec(view.trim())
  if (!match) return null
  return { value: match[1], unit: match[2], date: match[3] }
}

function dateRank(date: string): number | null {
  const match = /^(?:(\d{4})-)?(\d{1,2})-(\d{1,2})/.exec(date)
  return match ? Number(match[2]) * 100 + Number(match[3]) : null
}

function isOrderedByDate(dates: string[]): boolean {
  const ranks = dates.map(dateRank)
  if (!ranks.length || ranks.some(rank => rank === null)) return false
  const values = ranks as number[]
  let wraps = 0
  for (let index = 1; index < values.length; index++) {
    if (values[index] < values[index - 1]) wraps++
  }
  if (wraps === 0) return true
  if (wraps > 1) return false
  const minIndex = values.indexOf(Math.min(...values))
  return values.slice(minIndex).every((value, index, rest) => index === 0 || value >= rest[index - 1])
}

export function grantTimelineOf(rows: readonly UsageWindowReading[]): GrantTimeline | null {
  if (!rows.length) return null
  const parts = rows.map(row => grantPartsOf(row.view))
  if (parts.some(part => part === null)) return null
  const groups: GrantGroup[] = []
  rows.forEach((row, index) => {
    const part = parts[index] as { value: string; unit: string; date: string }
    const last = groups[groups.length - 1]
    if (last && last.date === part.date && last.unit === part.unit) {
      last.rows.push(row)
      last.values.push(part.value)
    } else {
      groups.push({ date: part.date, values: [part.value], unit: part.unit, rows: [row] })
    }
  })
  return { groups, ordered: isOrderedByDate(groups.map(group => group.date)) }
}

export function foldTitleText(fold: SupplementFold): string {
  return t('{name} · {count} 笔', { name: fold.name, count: fold.rows.length })
}

/* ─── 2. 积分明细（S-123） ─────────────────────────────────── */

export type CreditRow = {
  kind: 'snapshot' | 'record' | 'pack'
  name: string
  displayTitle: string
  category?: string
  reasonNote?: string
  view: string
  tone: 'ok' | 'warn' | 'bad' | 'muted'
  percent: number | null
  window: string | null
  title: string
  spent: boolean
  snapshot?: boolean
  amount: number | null
  remainValue: number | null
  unitLabel: string
  expiry: ExpiringCredit | null
  atMs: number | null
  expireAtMs: number | null
  expired: boolean
  dateGroupKey: string
  dateGroupLabel: string
  shortExpire: string | null
}

export function creditNumber(value: number): string {
  const rounded = Number(value.toFixed(2))
  return rounded.toLocaleString('en-US', { maximumFractionDigits: 2 })
}

function detailTime(value: number): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`
}

function shortDateTime(value: number, now = Date.now()): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const hm = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`
  const md = `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`
  return date.getFullYear() === new Date(now).getFullYear() ? `${md} ${hm}` : `${date.getFullYear()}-${md} ${hm}`
}

function dayDiffFromNow(targetMs: number, now: number): number {
  const target = new Date(targetMs)
  const base = new Date(now)
  const targetDay = Date.UTC(target.getFullYear(), target.getMonth(), target.getDate())
  const baseDay = Date.UTC(base.getFullYear(), base.getMonth(), base.getDate())
  return Math.round((targetDay - baseDay) / 86_400_000)
}

function dateGroupInfo(atMs: number | null, now: number): { key: string; label: string } {
  if (atMs === null || atMs <= 0) return { key: 'undated', label: t('其他记录') }
  const date = new Date(atMs)
  if (Number.isNaN(date.getTime())) return { key: 'undated', label: t('其他记录') }
  const md = `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`
  const key = `${date.getFullYear()}-${md}`
  const diff = dayDiffFromNow(atMs, now)
  if (diff === 0) return { key, label: t('今天 · {date}', { date: md }) }
  if (diff === -1) return { key, label: t('昨天 · {date}', { date: md }) }
  return { key, label: date.getFullYear() === new Date(now).getFullYear() ? md : key }
}

function shortExpireLabel(options: {
  daily: boolean
  rolling: boolean
  resetAt: number | null
  expireAt: number | null
  expired: boolean
  now: number
}): string | null {
  const { daily, rolling, resetAt, expireAt, expired, now } = options
  if (daily) return t('每日重置')
  if (rolling && resetAt !== null && resetAt > 0) return t('重置 {date}', { date: shortDateTime(resetAt, now) })
  if (expireAt === null || expireAt <= 0) return null
  if (expired) return t('已过期')
  const date = new Date(expireAt)
  if (Number.isNaN(date.getTime())) return null
  const diff = dayDiffFromNow(expireAt, now)
  const hm = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`
  if (diff === 0) return t('今天 {time} 到期', { time: hm })
  if (diff === 1) return t('明天 {time} 到期', { time: hm })
  const md = `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`
  const datePart = date.getFullYear() === new Date(now).getFullYear() ? md : `${date.getFullYear()}-${md}`
  return t('{date} 到期', { date: datePart })
}

function parseTitleParts(rawName: string, isRecord: boolean, amount: number | null): {
  category?: string
  displayTitle: string
} {
  const matched = rawName.match(/^[【\[]([^】\]]+)[】\]]\s*(.+)$/)
  if (matched) return { category: matched[1].trim(), displayTitle: matched[2].trim() || rawName }
  if (isRecord) {
    if (rawName.includes('过期')) return { category: t('过期'), displayTitle: rawName }
    if (rawName.includes('登录')) return { category: t('登录'), displayTitle: rawName }
    if (amount !== null && amount < 0) return { category: t('扣减'), displayTitle: rawName }
  }
  return { displayTitle: rawName }
}

function unitLabelOf(unit: string): string {
  return usageUnitLabel(unit, t)
}

/** 把积分包 / 积分流水 / 快照读数归一为明细行（与桌面 accounts-credit-detail-data.ts 同口径）。 */
export function creditRowsOf(entry: UsageObject | null | undefined, now = Date.now()): CreditRow[] {
  if (!entry) return []
  const packs = creditPacksOf(entry)
  const defaultUnit = creditExpiryUnitOf(entry)
  const rows: CreditRow[] = []
  for (const pack of packs) {
    const snapshot = snapshotReadingOf(pack, t, creditNumber)
    if (snapshot) {
      const window = snapshot.daily ? t('每日重置') : null
      const group = dateGroupInfo(null, now)
      rows.push({
        kind: 'snapshot',
        name: snapshot.name,
        displayTitle: snapshot.name,
        category: snapshot.daily ? t('每日重置') : undefined,
        view: snapshot.view,
        tone: snapshot.tone === 'ok' ? 'ok' : 'muted',
        percent: null,
        window,
        title: [snapshot.name, snapshot.view, window].filter(Boolean).join(' · '),
        spent: false,
        snapshot: true,
        amount: null,
        remainValue: null,
        unitLabel: unitLabelOf(String(pack.unit || '').trim()),
        expiry: null,
        atMs: null,
        expireAtMs: null,
        expired: false,
        dateGroupKey: group.key,
        dateGroupLabel: group.label,
        shortExpire: window,
      })
      continue
    }

    const rawName = String(pack.name || '').trim() || t('积分包')
    if (pack.record === true) {
      const amount = usageNumberOrNull(pack.amount)
      const unit = String(pack.unit || '').trim()
      const displayUnit = unit ? unitLabelOf(unit) : ''
      const at = usageNumberOrNull(pack.at)
      const expireAt = usageNumberOrNull(pack.expireAt)
      const expired = expireAt !== null && expireAt > 0 && expireAt <= now
      const value = amount === null ? '—' : `${amount > 0 ? '+' : '-'}${creditNumber(Math.abs(amount))}`
      const view = displayUnit && value !== '—' ? `${value} ${displayUnit}` : value
      const parts: string[] = []
      if (at !== null && at > 0) parts.push(detailTime(at))
      if (expireAt !== null && expireAt > 0) {
        parts.push(expired ? t('已过期') : t('{time} 到期', { time: detailTime(expireAt) }))
      }
      const remark = String(pack.remark || '').trim()
      const parsed = parseTitleParts(rawName, true, amount)
      const atMs = at !== null && at > 0 ? at : null
      const group = dateGroupInfo(atMs, now)
      const expireAtMs = expireAt !== null && expireAt > 0 ? expireAt : null
      rows.push({
        kind: 'record',
        name: rawName,
        displayTitle: parsed.displayTitle,
        category: parsed.category,
        reasonNote: remark || undefined,
        view,
        tone: amount !== null && amount < 0 ? 'muted' : 'ok',
        percent: null,
        window: parts.length ? parts.join(' · ') : null,
        title: [rawName, view, atMs ? detailTime(atMs) : '', remark].filter(Boolean).join(' · '),
        spent: false,
        amount,
        remainValue: null,
        unitLabel: displayUnit,
        expiry: null,
        atMs,
        expireAtMs,
        expired,
        dateGroupKey: group.key,
        dateGroupLabel: group.label,
        shortExpire: shortExpireLabel({ daily: false, rolling: false, resetAt: null, expireAt: expireAtMs, expired, now }),
      })
      continue
    }

    const unit = String(pack.unit || '').trim()
    const displayUnit = unit ? unitLabelOf(unit) : ''
    const total = usageNumberOrNull(pack.total)
    const used = usageNumberOrNull(pack.used)
    const remain = usageNumberOrNull(pack.remain)
    const unlimited = pack.unlimited === true
    const grantAt = usageNumberOrNull(pack.grantAt)
    const startAt = usageNumberOrNull(pack.startAt)
    const expireAt = usageNumberOrNull(pack.expireAt)
    const daily = pack.daily === true
    const rolling = pack.rolling === true
    const resetAt = usageNumberOrNull(pack.resetAt)
    const declaredPercent = usageNumberOrNull(pack.remainingPercent)
    const reason = String(pack.grantReason || '').trim()
    const expired = expireAt !== null && expireAt > 0 && expireAt <= now
    const hasTotal = total !== null && total > 0
    const amount = unlimited
      ? t('不限')
      : remain !== null
        ? hasTotal
          ? t('剩 {remaining} / {total}', { remaining: creditNumber(remain), total: creditNumber(total) })
          : t('剩 {remaining}', { remaining: creditNumber(remain) })
        : used !== null
          ? t('已用 {used}', { used: creditNumber(used) })
          : declaredPercent !== null
            ? t('剩余 {percent}%', { percent: Math.round(declaredPercent) })
            : '—'
    const view = !unlimited && displayUnit && amount !== '—' ? `${amount} ${displayUnit}` : amount
    const percent = hasTotal && remain !== null
      ? Math.max(0, Math.min(100, (remain / total) * 100))
      : declaredPercent === null
        ? null
        : Math.max(0, Math.min(100, declaredPercent))
    const exhausted = (remain !== null && remain <= 0)
      || (remain === null && used !== null && hasTotal && used >= total)
    const spent = !unlimited && !daily && !rolling && (exhausted || expired)
    const parts: string[] = []
    if (grantAt !== null && grantAt > 0) parts.push(t('{time} 领取', { time: detailTime(grantAt) }))
    else if (startAt !== null && startAt > 0) parts.push(t('{time} 生效', { time: detailTime(startAt) }))
    if (daily) parts.push(t('每日重置'))
    else if (rolling && resetAt !== null && resetAt > 0) parts.push(t('重置 {date}', { date: detailTime(resetAt) }))
    else if (expireAt !== null && expireAt > 0) parts.push(expired ? t('已过期') : t('{time} 到期', { time: detailTime(expireAt) }))
    if (reason) parts.push(reason)
    const tone: CreditRow['tone'] = expired || remain === 0
      ? 'muted'
      : percent !== null && percent < 20
        ? 'warn'
        : remain === null && used === null && !unlimited
          ? 'muted'
          : 'ok'
    const atMs = grantAt !== null && grantAt > 0 ? grantAt : startAt !== null && startAt > 0 ? startAt : null
    const parsed = parseTitleParts(rawName, false, null)
    const category = parsed.category || (daily ? t('每日重置') : rolling ? t('周期重置') : undefined)
    const group = dateGroupInfo(atMs, now)
    const expireAtMs = expireAt !== null && expireAt > 0 ? expireAt : null
    rows.push({
      kind: 'pack',
      name: rawName,
      displayTitle: parsed.displayTitle,
      category,
      reasonNote: reason && reason !== rawName ? reason : undefined,
      view,
      tone,
      percent,
      window: parts.length ? parts.join(' · ') : null,
      title: [rawName, view, expireAt && expireAt > 0 ? t('到期 {time}', { time: detailTime(expireAt) }) : '', reason]
        .filter(Boolean)
        .join(' · '),
      spent,
      amount: null,
      remainValue: remain,
      unitLabel: displayUnit || (defaultUnit ? unitLabelOf(defaultUnit) : ''),
      expiry: expiringCreditOf(pack, defaultUnit, now),
      atMs,
      expireAtMs,
      expired,
      dateGroupKey: group.key,
      dateGroupLabel: group.label,
      shortExpire: shortExpireLabel({
        daily,
        rolling,
        resetAt: resetAt !== null && resetAt > 0 ? resetAt : null,
        expireAt: expireAtMs,
        expired,
        now,
      }),
    })
  }
  return rows
}

export type CreditDateGroup = {
  key: string
  label: string
  rows: CreditRow[]
  summaryText: string | null
}

/** 按领取 / 发生日期归档（最近日期在前，无日期排在最后）；同日内保留后端原始顺序。 */
export function groupCreditRowsByDate(rows: readonly CreditRow[]): CreditDateGroup[] {
  const byKey = new Map<string, { label: string; rows: CreditRow[] }>()
  for (const row of rows) {
    const existing = byKey.get(row.dateGroupKey)
    if (existing) existing.rows.push(row)
    else byKey.set(row.dateGroupKey, { label: row.dateGroupLabel, rows: [row] })
  }
  const sortedKeys = [...byKey.keys()].sort((a, b) => {
    if (a === 'undated') return 1
    if (b === 'undated') return -1
    return b.localeCompare(a)
  })
  return sortedKeys.map(key => {
    const entry = byKey.get(key)!
    const units = new Set(entry.rows.map(row => row.unitLabel).filter(Boolean))
    const canSumRemain = units.size === 1
      && entry.rows.every(row => row.amount === null && row.remainValue !== null)
    const summaryText = canSumRemain
      ? t('余 {value} {unit}', {
          value: creditNumber(entry.rows.reduce((sum, row) => sum + (row.remainValue ?? 0), 0)),
          unit: [...units][0],
        }).trim()
      : t('{count} 份', { count: entry.rows.length })
    return { key, label: entry.label, rows: entry.rows, summaryText }
  })
}

export function creditExpiryBadgeText(expiry: ExpiringCredit, now: number): { text: string; today: boolean } {
  return {
    text: creditExpiryLabel(expiry.expireAt, t, now),
    today: isCreditExpiringToday(expiry.expireAt, now),
  }
}

/* ─── 3. Codex 切号（S-127） / 重置卡（S-128） ─────────────── */

export type CodexClientStatus = {
  codexHome: string
  authFileExists: boolean
  configFileExists: boolean
  activeAccountId?: string | null
  activeEmail?: string | null
  credentialsStore: string
  keyringMayOverride: boolean
  gatewayTakeoverActive: boolean
  activeModelProvider?: string | null
  currentServiceTier?: string | null
}

export type CodexSwitchMode = 'switch_only' | 'switch_and_restart'

export type CodexSwitchPayload = {
  mode: CodexSwitchMode
  codexHome?: string
  serviceTier?: string
  ensureFileStore: boolean
  switchToOfficialAuth: boolean
}

export type CodexSwitchResult = {
  ok?: boolean
  accountId?: string
  codexHome?: string
  mode?: string
  restarted?: boolean
  warnings?: string[]
  status?: CodexClientStatus | null
}

const CODEX_TIERS = new Set(['default', 'priority', 'ultrafast'])

/** Codex 账号是否可切号；可用返回空串，否则返回原因文案。 */
export function codexSwitchUnavailableReason(account: {
  provider?: string
  hasCredentials?: boolean
  needsRelogin?: boolean
  available?: boolean
}): string {
  if (String(account.provider || '') !== 'codex-subscription') return t('仅 Codex 订阅账号支持切号')
  if (account.needsRelogin === true) return t('该账号需要重新登录，无法切号')
  if (account.hasCredentials === false || account.available === false) return t('该账号凭证不完整，无法切号')
  return ''
}

/** 构造 POST /api/accounts/{id}/codex-switch 请求体（与后端 SwitchOptions camelCase 对齐）。 */
export function buildCodexSwitchPayload(input: {
  mode?: string
  codexHome?: string
  serviceTier?: string
  ensureFileStore?: boolean
  switchToOfficialAuth?: boolean
}): CodexSwitchPayload {
  const mode: CodexSwitchMode = input.mode === 'switch_and_restart' ? 'switch_and_restart' : 'switch_only'
  const home = String(input.codexHome || '').trim()
  const tier = String(input.serviceTier || '').trim()
  const payload: CodexSwitchPayload = {
    mode,
    ensureFileStore: input.ensureFileStore !== false,
    switchToOfficialAuth: input.switchToOfficialAuth === true,
  }
  if (home) payload.codexHome = home
  if (tier && CODEX_TIERS.has(tier)) payload.serviceTier = tier
  return payload
}

export type ResetCreditItem = {
  id: string
  status: string
  resetType?: string
  title?: string
  description?: string
  grantedAt?: string
  grantedAtMs?: number
  expiresAt?: string
  expiresAtMs?: number
  redeemedAt?: string
  redeemedAtMs?: number
  expired: boolean
  redeemable: boolean
}

export type PendingRedeem = {
  redeemRequestId: string
  creditId: string
  createdAt: number
  expiresAtMs?: number
}

export type ResetCreditsReport = {
  accountId: string
  availableCount: number
  totalCount: number
  soonestExpiresAt?: number | null
  recommendedCreditId?: string | null
  credits: ResetCreditItem[]
  pendingRedeem?: PendingRedeem | null
  fetchedAt: number
}

export type ConsumeResetCreditResult = {
  ok: boolean
  code?: string
  message?: string
  creditId?: string
  clearedCooldowns?: number
  usageRefreshed?: boolean
}

export function normalizeResetCreditsReport(raw: unknown): ResetCreditsReport {
  const data = objectOf(raw) || {}
  const credits: ResetCreditItem[] = []
  if (Array.isArray(data.credits)) {
    for (const value of data.credits) {
      const item = objectOf(value)
      if (!item) continue
      const id = typeof item.id === 'string' ? item.id : ''
      if (!id) continue
      credits.push({
        id,
        status: typeof item.status === 'string' ? item.status : 'unknown',
        resetType: typeof item.resetType === 'string' ? item.resetType : undefined,
        title: typeof item.title === 'string' ? item.title : undefined,
        description: typeof item.description === 'string' ? item.description : undefined,
        grantedAt: typeof item.grantedAt === 'string' ? item.grantedAt : undefined,
        grantedAtMs: typeof item.grantedAtMs === 'number' ? item.grantedAtMs : undefined,
        expiresAt: typeof item.expiresAt === 'string' ? item.expiresAt : undefined,
        expiresAtMs: typeof item.expiresAtMs === 'number' ? item.expiresAtMs : undefined,
        redeemedAt: typeof item.redeemedAt === 'string' ? item.redeemedAt : undefined,
        redeemedAtMs: typeof item.redeemedAtMs === 'number' ? item.redeemedAtMs : undefined,
        expired: item.expired === true,
        redeemable: item.redeemable === true,
      })
    }
  }
  const pendingRaw = objectOf(data.pendingRedeem)
  const pendingRedeem: PendingRedeem | null = pendingRaw
    && typeof pendingRaw.redeemRequestId === 'string'
    && typeof pendingRaw.creditId === 'string'
    ? {
        redeemRequestId: pendingRaw.redeemRequestId,
        creditId: pendingRaw.creditId,
        createdAt: Number(pendingRaw.createdAt) || 0,
        expiresAtMs: typeof pendingRaw.expiresAtMs === 'number' ? pendingRaw.expiresAtMs : undefined,
      }
    : null
  return {
    accountId: typeof data.accountId === 'string' ? data.accountId : '',
    availableCount: Math.max(0, Math.round(Number(data.availableCount) || 0)),
    totalCount: credits.length || Math.max(0, Math.round(Number(data.totalCount) || 0)),
    soonestExpiresAt: typeof data.soonestExpiresAt === 'number' ? data.soonestExpiresAt : null,
    recommendedCreditId: typeof data.recommendedCreditId === 'string' ? data.recommendedCreditId : null,
    credits,
    pendingRedeem,
    fetchedAt: Number(data.fetchedAt) || 0,
  }
}

export function formatResetCreditRemaining(
  targetMs: number | null | undefined,
  nowMs: number,
): { text: string; urgent: boolean; expired: boolean } | null {
  if (!targetMs || !Number.isFinite(targetMs)) return null
  const diff = targetMs - nowMs
  if (diff <= 0) return { text: t('已过期'), urgent: false, expired: true }
  const hours = diff / 3_600_000
  if (hours < 1) {
    const mins = Math.max(1, Math.ceil(diff / 60_000))
    return { text: t('{n} 分钟后过期', { n: mins }), urgent: true, expired: false }
  }
  if (hours < 48) {
    return { text: t('{n} 小时后过期', { n: Math.ceil(hours) }), urgent: true, expired: false }
  }
  const days = Math.floor(hours / 24)
  return { text: t('{n} 天后过期', { n: days }), urgent: days <= 3, expired: false }
}

export function shortCreditId(id: string): string {
  return id.length <= 22 ? id : `${id.slice(0, 12)}…${id.slice(-6)}`
}

export function selectRecommendedCredit(report: ResetCreditsReport | null | undefined): ResetCreditItem | null {
  if (!report) return null
  return report.credits.find(item => item.id === report.recommendedCreditId && item.redeemable)
    || report.credits.find(item => item.redeemable)
    || null
}

export function resetCreditStatusView(item: ResetCreditItem): {
  key: 'available' | 'used' | 'expired' | 'other'
  label: string
  tone: 'success' | 'neutral' | 'danger' | 'warning'
} {
  if (item.redeemable) return { key: 'available', label: t('可用'), tone: 'success' }
  if (item.status === 'redeemed') return { key: 'used', label: t('已使用'), tone: 'neutral' }
  if (item.expired || item.status === 'expired') return { key: 'expired', label: t('已过期'), tone: 'danger' }
  return { key: 'other', label: item.status || t('未知'), tone: 'warning' }
}

export function buildConsumeResetCreditPayload(creditId: string): { creditId: string; confirm: true } {
  return { creditId, confirm: true }
}

/** Codex 重置卡徽标计数 / 最近到期：来自用量条目（wham/usage 透传）。 */
export function codexResetCreditsBadgeOf(entry: UsageObject | null | undefined): {
  count: number
  soonestExpiresAt: number | null
} {
  if (!entry) return { count: 0, soonestExpiresAt: null }
  const count = typeof entry.resetCreditsAvailable === 'number' ? entry.resetCreditsAvailable : 0
  const soonest = typeof entry.resetCreditsSoonestExpiresAt === 'number'
    ? entry.resetCreditsSoonestExpiresAt
    : null
  return { count: Math.max(0, count), soonestExpiresAt: soonest }
}

/* ─── 4. ZCode 套餐明细 / 通道（S-126 / S-129） ─────────────── */

export function supportsZcodePlanDetails(account: {
  provider?: string
  canClaim?: boolean
} | null | undefined): boolean {
  if (!account) return false
  const provider = String(account.provider || '').trim().toLowerCase()
  if (provider === 'zcode' || provider === 'zcode-intl') return true
  return account.canClaim === true
}

export function checkinPlanEntryOf(
  account: {
    id: string
    provider?: string
    claimPlans?: Record<string, unknown> | null
  },
  title: string,
): PlanEntry {
  const claimPlans: Record<string, number> | null = account.claimPlans
    && typeof account.claimPlans === 'object'
    ? Object.fromEntries(
        Object.entries(account.claimPlans)
          .map(([key, value]) => [key, Number(value)] as const)
          .filter(([, value]) => Number.isFinite(value)),
      )
    : null
  return {
    id: account.id,
    name: title,
    provider: account.provider || '',
    claimAt: null,
    claimPlans,
  }
}
