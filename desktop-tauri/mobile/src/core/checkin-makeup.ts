import type {
  ScheduleEntry,
  ScheduleProviderRow,
  ScheduleTargetKind,
} from '../../../ui-shared/checkin'
import {
  checkinEnd,
  checkinMakeupTime,
  checkinRangeText,
  providerCheckinEnd,
} from '../../../ui-shared/checkin-window'
import type { SchedulePatch } from './api-checkin'

/**
 * 定时补签 / 活动窗口重试的纯逻辑（N-17）。
 *
 * 口径与桌面端 `checkin-schedule-model.ts` / `checkin-makeup-editor.tsx` 保持一致：
 *   · 补签启用 = `retryTime` 非空；等待间隔与活动重试共用 `retryGapMinutes`；
 *   · 活动重试启用 = `retryGapMinutes > 0 && retryLimit > 0`；
 *   · 补签实际时刻 = max(主签到区间结束 + max(1, 间隔), 补签不早于)；
 *   · 关补签只清 `retryTime`，不动间隔；关活动重试把 `retryLimit` 置 0，不动间隔。
 * 所有函数无副作用，供面板、编辑器与 node --test 直接复用。
 */

const CAMPAIGN_PREFIX = 'campaign:'
export const MAKEUP_GAP_MAX = 120
export const MAKEUP_LIMIT_MIN = 1
export const MAKEUP_LIMIT_MAX = 20

export type MakeupEditorKind = 'makeup' | 'retry'

export type MakeupTargetOption = {
  id: string
  provider?: string
  kind?: ScheduleTargetKind
  label: string
  builtinTime?: string | null
}

export type MakeupProviderRow = {
  id: string
  provider: string
  kind: ScheduleTargetKind
  label: string
  time: string
  timeEnd: string
}

export type MakeupPreviewGroup = {
  key: string
  time: string
  timeEnd: string
  rangeText: string
  rows: MakeupProviderRow[]
  makeupTime: string
}

export type MakeupDraft = {
  enabled: boolean
  time: string
  gap: string
  limit: string
}

export type MakeupFieldError = 'time' | 'gap' | 'limit'

export type MakeupValidation = {
  valid: boolean
  errors: MakeupFieldError[]
  gap: number
  limit: number
  time: string
}

export function makeupTargetKind(item: { id: string; kind?: ScheduleTargetKind }): ScheduleTargetKind {
  if (item.kind === 'campaign' || item.kind === 'daily') return item.kind
  return item.id.startsWith(CAMPAIGN_PREFIX) ? 'campaign' : 'daily'
}

export function makeupTargetProvider(item: { id: string; provider?: string }): string {
  if (item.provider) return item.provider
  return item.id.startsWith(CAMPAIGN_PREFIX) ? item.id.slice(CAMPAIGN_PREFIX.length) : item.id
}

export function validClockTime(value: string): boolean {
  return /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value.trim())
}

export function isMakeupEnabled(entry: Pick<ScheduleEntry, 'retryTime'>): boolean {
  return Boolean(entry.retryTime && entry.retryTime.trim())
}

export function isMakeupPaused(entry: Pick<ScheduleEntry, 'enabled'>, masterOn: boolean): boolean {
  return !masterOn || !entry.enabled
}

export function activityRetryEnabled(
  entry: Pick<ScheduleEntry, 'retryGapMinutes' | 'retryLimit'>,
): boolean {
  return Number(entry.retryGapMinutes) > 0 && Number(entry.retryLimit) > 0
}

export function effectiveMakeupGap(entry: Pick<ScheduleEntry, 'retryGapMinutes'>): number {
  return Math.max(1, Number(entry.retryGapMinutes) || 0)
}

export function defaultMakeupDraft(
  entry: ScheduleEntry,
  kind: MakeupEditorKind,
  defaultRetryTime: string,
): MakeupDraft {
  const gap = Number(entry.retryGapMinutes) || 0
  return {
    enabled: kind === 'makeup' ? isMakeupEnabled(entry) : activityRetryEnabled(entry),
    time: entry.retryTime || defaultRetryTime,
    gap: kind === 'retry' && gap <= 0 ? '10' : String(Math.max(0, gap)),
    limit: String(entry.retryLimit || 3),
  }
}

export function validateMakeupDraft(kind: MakeupEditorKind, draft: MakeupDraft): MakeupValidation {
  const time = draft.time.trim()
  const gapText = String(draft.gap).trim()
  const limitText = String(draft.limit).trim()
  const gap = Number(gapText)
  const limit = Number(limitText)
  const gapValid = gapText !== '' && Number.isInteger(gap) && gap >= 0 && gap <= MAKEUP_GAP_MAX
  const timeValid = validClockTime(time)
  const limitValid = limitText !== '' && Number.isInteger(limit)
    && limit >= MAKEUP_LIMIT_MIN && limit <= MAKEUP_LIMIT_MAX
  const errors: MakeupFieldError[] = []
  if (!draft.enabled) {
    return { valid: true, errors, gap: gapValid ? gap : 0, limit: limitValid ? limit : 0, time }
  }
  if (kind === 'makeup') {
    if (!timeValid) errors.push('time')
    if (!gapValid) errors.push('gap')
  } else {
    if (!gapValid || gap <= 0) errors.push('gap')
    if (!limitValid) errors.push('limit')
  }
  return { valid: errors.length === 0, errors, gap: gapValid ? gap : 0, limit: limitValid ? limit : 0, time }
}

/** 与桌面 `schedulePayload(entry, changes)` 同形：带上条目全部字段，再叠加变化项。 */
export function schedulePayloadFromEntry(
  entry: ScheduleEntry,
  changes: Record<string, unknown> = {},
): SchedulePatch {
  return {
    id: entry.id,
    label: entry.label ?? '',
    enabled: entry.enabled,
    time: entry.time,
    timeEnd: checkinEnd(entry.time, entry.timeEnd),
    providers: [...entry.providers],
    providerTimes: { ...(entry.providerTimes || {}) },
    retryTime: entry.retryTime,
    retryGapMinutes: entry.retryGapMinutes,
    retryLimit: entry.retryLimit,
    ...changes,
  }
}

export function buildMakeupSavePayload(
  entry: ScheduleEntry,
  kind: MakeupEditorKind,
  draft: MakeupDraft,
): SchedulePatch {
  const checked = validateMakeupDraft(kind, draft)
  const enabled = draft.enabled && checked.valid
  if (kind === 'makeup') {
    return schedulePayloadFromEntry(entry, {
      retryTime: enabled ? checked.time : '',
      ...(enabled ? { retryGapMinutes: checked.gap } : {}),
    })
  }
  return schedulePayloadFromEntry(entry, {
    retryLimit: enabled ? checked.limit : 0,
    ...(enabled ? { retryGapMinutes: checked.gap } : {}),
  })
}

export function buildMakeupTogglePayload(
  entry: ScheduleEntry,
  nextEnabled: boolean,
  defaultRetryTime: string,
): SchedulePatch {
  return schedulePayloadFromEntry(entry, {
    retryTime: nextEnabled ? (validClockTime(defaultRetryTime) ? defaultRetryTime : '00:10') : '',
  })
}

export function makeupRows(entry: ScheduleEntry, options: ReadonlyArray<MakeupTargetOption>): MakeupProviderRow[] {
  return entry.providers.map(id => {
    const row = entry.providerRows?.find(item => item.id === id)
    const option = options.find(item => item.id === id)
    const provider = row?.provider || option?.provider || makeupTargetProvider({ id })
    const kind = makeupTargetKind({ id, kind: row?.kind ?? option?.kind })
    const label = row?.label || option?.label || provider
    const time = entry.providerTimes?.[id] || option?.builtinTime || row?.time || entry.time
    const timeEnd = row?.timeEnd || providerCheckinEnd(time, entry.time, entry.timeEnd)
    return { id, provider, kind, label, time, timeEnd }
  })
}

export function groupMakeupRows(rows: ReadonlyArray<MakeupProviderRow>): Array<{
  key: string
  time: string
  timeEnd: string
  rangeText: string
  rows: MakeupProviderRow[]
}> {
  const groups = new Map<string, MakeupProviderRow[]>()
  for (const row of rows) {
    const key = checkinRangeText(row.time, row.timeEnd)
    groups.set(key, [...(groups.get(key) || []), row])
  }
  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, groupRows]) => ({
      key,
      time: groupRows[0].time,
      timeEnd: groupRows[0].timeEnd,
      rangeText: key,
      rows: groupRows,
    }))
}

/** 已保存条目的逐家补签时刻（后端算好的 `providerRetryTimes` 优先，否则本地按公式推）。 */
export function savedMakeupGroups(entry: ScheduleEntry, options: ReadonlyArray<MakeupTargetOption>): MakeupPreviewGroup[] {
  const rows = makeupRows(entry, options)
  return groupMakeupRows(rows).map(group => ({
    ...group,
    makeupTime: group.rows.every(row => entry.providerRetryTimes?.[row.id])
      ? (entry.providerRetryTimes?.[group.rows[0].id] || '')
      : checkinMakeupTime(
        group.timeEnd || group.time,
        entry.retryTime,
        effectiveMakeupGap(entry),
      ) || entry.providerRetryTimes?.[group.rows[0].id] || '',
  }))
}

/** 编辑器里的预览：按草稿的开关/不早于/间隔重算每组实际补签时刻。 */
export function previewMakeupGroups(
  entry: ScheduleEntry,
  options: ReadonlyArray<MakeupTargetOption>,
  draft: MakeupDraft,
): MakeupPreviewGroup[] {
  const checked = validateMakeupDraft('makeup', { ...draft, enabled: true })
  const rows = makeupRows(entry, options)
  return groupMakeupRows(rows).map(group => ({
    ...group,
    makeupTime: draft.enabled && checked.valid
      ? checkinMakeupTime(group.timeEnd || group.time, checked.time, checked.gap)
      : '',
  }))
}

export type MakeupSummary = {
  makeupEnabled: boolean
  makeupPaused: boolean
  gapMinutes: number
  retryTime: string
  activityEnabled: boolean
  activityActive: boolean
  waitingCount: number
  exhaustedCount: number
}

export function summarizeMakeup(entry: ScheduleEntry, masterOn: boolean): MakeupSummary {
  const makeupEnabled = isMakeupEnabled(entry)
  const activityEnabled = activityRetryEnabled(entry)
  const active = masterOn && entry.enabled && activityEnabled
  return {
    makeupEnabled,
    makeupPaused: isMakeupPaused(entry, masterOn),
    gapMinutes: effectiveMakeupGap(entry),
    retryTime: entry.retryTime,
    activityEnabled,
    activityActive: active,
    waitingCount: active ? Number(entry.retryCount) || 0 : 0,
    exhaustedCount: active ? (entry.retryExhausted?.length ?? 0) : 0,
  }
}

export function isCheckinScheduleRowValid(row: Pick<ScheduleProviderRow, 'id'>): boolean {
  return typeof row.id === 'string' && row.id.length > 0
}
