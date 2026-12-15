import { MAINTENANCE_TASKS } from '../../../ui-shared/maintenance-types'
import type {
  MaintenanceDetail,
  MaintenanceItem,
  MaintenanceOverview,
  MaintenanceQuery,
  MaintenanceResultStatus,
  MaintenanceRun,
  MaintenanceTask,
  MaintenanceTaskId,
  MaintenanceTaskPatch,
  ProviderWarmupRule,
  WarmupConfig,
  WarmupProviderOption,
  WarmupScheduleMode,
  WarmupWindowTarget,
} from '../../../ui-shared/maintenance-types'

/**
 * 自动维护页（G-09 / S-77..S-84）纯逻辑：查询串、明细筛选分页、
 * 预热配置归一化/校验/请求体、维护设置补丁与间隔校验。
 * 口径对齐 ui-shared 的 desktop 组件（maintenance-panel / records / details /
 * settings / warmup-dialog），全部无副作用，供页面与 node --test 复用。
 */

export const MAINTENANCE_TASK_IDS: readonly MaintenanceTaskId[] = MAINTENANCE_TASKS
export const MAINTENANCE_DETAIL_PAGE_SIZE = 10

export const DEFAULT_MAINTENANCE_QUERY: MaintenanceQuery = {
  taskId: '',
  source: '',
  status: '',
  keyword: '',
  offset: 0,
  limit: 10,
}

export function buildMaintenanceQueryString(query: MaintenanceQuery): string {
  const params = new URLSearchParams()
  if (query.taskId) params.set('taskId', query.taskId)
  if (query.source) params.set('source', query.source)
  if (query.status) params.set('status', query.status)
  const keyword = query.keyword.trim()
  if (keyword) params.set('keyword', keyword)
  params.set('offset', String(Math.max(0, query.offset)))
  params.set('limit', String(Math.max(1, query.limit)))
  return `?${params.toString()}`
}

export function hasMaintenanceFailures(run: Pick<MaintenanceRun, 'failed' | 'metadata'>): boolean {
  return run.failed > 0 || run.metadata?.status === 'failed'
}

export function hasRunningMaintenance(overview: MaintenanceOverview | null, detail?: MaintenanceDetail | null): boolean {
  if (detail?.status === 'running') return true
  if (!overview) return false
  return overview.tasks.some(task => task.running)
    || overview.records.items.some(run => run.status === 'running')
}

export function isMaintenanceTaskFailed(
  task: MaintenanceTask,
  latest: MaintenanceRun | undefined,
  busy: MaintenanceTaskId | '' = '',
): boolean {
  if (task.running || busy === task.id) return false
  if (!latest) return false
  return latest.status === 'failed' || latest.status === 'partial' || hasMaintenanceFailures(latest)
}

export function canRetryMaintenance(detail: MaintenanceDetail | null | undefined): boolean {
  if (!detail) return false
  if (detail.status === 'running' || detail.status === 'interrupted') return false
  return hasMaintenanceFailures(detail)
}

export function filterDetailItems(
  items: ReadonlyArray<MaintenanceItem>,
  filter: 'all' | MaintenanceResultStatus,
  provider: string,
): MaintenanceItem[] {
  return items.filter(item =>
    (filter === 'all' || item.status === filter)
    && (!provider || item.provider === provider),
  )
}

export function countDetailStatuses(items: ReadonlyArray<MaintenanceItem>): {
  all: number
  failed: number
  refreshed: number
  skipped: number
} {
  const counts = { all: items.length, failed: 0, refreshed: 0, skipped: 0 }
  for (const item of items) {
    if (item.status === 'failed') counts.failed += 1
    else if (item.status === 'refreshed') counts.refreshed += 1
    else if (item.status === 'skipped') counts.skipped += 1
  }
  return counts
}

export function detailProviderOptions(items: ReadonlyArray<MaintenanceItem>): Array<{ value: string; label: string }> {
  const map = new Map<string, string>()
  for (const item of items) map.set(item.provider, item.providerLabel || item.provider)
  return [...map.entries()]
    .sort((left, right) => left[1].localeCompare(right[1]))
    .map(([value, label]) => ({ value, label }))
}

export function paginateItems<T>(
  items: ReadonlyArray<T>,
  page: number,
  pageSize = MAINTENANCE_DETAIL_PAGE_SIZE,
): { page: number; pageCount: number; items: T[] } {
  const size = Math.max(1, pageSize)
  const pageCount = Math.max(1, Math.ceil(items.length / size))
  const current = Math.min(Math.max(1, Math.trunc(page) || 1), pageCount)
  return {
    page: current,
    pageCount,
    items: items.slice((current - 1) * size, current * size),
  }
}

export function pageOfOffset(offset: number, limit: number): number {
  const safeLimit = Math.max(1, limit)
  return Math.floor(Math.max(0, offset) / safeLimit) + 1
}

export function pageCountOfTotal(total: number, limit: number): number {
  const safeLimit = Math.max(1, limit)
  return Math.max(1, Math.ceil(Math.max(0, total) / safeLimit))
}

export function clampOffset(offset: number, total: number, limit: number): number {
  const safeLimit = Math.max(1, limit)
  const lastOffset = Math.max(0, (Math.ceil(Math.max(0, total) / safeLimit) - 1) * safeLimit)
  return Math.min(Math.max(0, offset), lastOffset)
}

export function formatDurationSeconds(ms: number | null | undefined): number | null {
  if (ms == null || !Number.isFinite(ms)) return null
  return Number((ms / 1000).toFixed(1))
}

export function validMaintenanceClock(value: string): boolean {
  return /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value.trim())
}

export function defaultWarmupRule(provider: WarmupProviderOption): ProviderWarmupRule {
  const targets: Record<string, string> = {}
  for (const group of provider.groups) {
    if (group.defaultModel) targets[group.id] = group.defaultModel
  }
  return {
    enabled: false,
    accountScope: 'all_enabled',
    accountIds: [],
    targets,
  }
}

export function normalizeWarmupConfig(
  input: Partial<WarmupConfig> | null | undefined,
  providers: ReadonlyArray<WarmupProviderOption>,
): WarmupConfig {
  const merged: Record<string, ProviderWarmupRule> = {}
  for (const [providerId, rule] of Object.entries(input?.providers || {})) {
    merged[providerId] = {
      enabled: Boolean(rule?.enabled),
      accountScope: rule?.accountScope === 'selected' ? 'selected' : 'all_enabled',
      accountIds: Array.isArray(rule?.accountIds) ? [...rule.accountIds] : [],
      targets: { ...(rule?.targets || {}) },
    }
  }
  for (const provider of providers) {
    if (!merged[provider.id]) merged[provider.id] = defaultWarmupRule(provider)
  }
  const weeklyDays = Array.isArray(input?.weeklyDays) ? [...input.weeklyDays] : [1]
  return {
    enabled: Boolean(input?.enabled),
    windowTarget: input?.windowTarget === '5h' || input?.windowTarget === 'either' ? input.windowTarget : 'weekly',
    scheduleMode:
      input?.scheduleMode === 'daily' || input?.scheduleMode === 'hourly' || input?.scheduleMode === 'on_reset'
        ? input.scheduleMode
        : 'weekly',
    weeklyDays,
    runTime: input?.runTime || '08:00',
    everyDays: Number(input?.everyDays) || 1,
    everyHours: Number(input?.everyHours) || 5,
    cooldownHours: Number(input?.cooldownHours) || 4,
    onlyFullWindow: input?.onlyFullWindow !== false,
    prompt: input?.prompt || '你好',
    providers: merged,
  }
}

export type WarmupValidationError =
  | 'providers'
  | 'weeklyDays'
  | 'prompt'
  | 'runTime'
  | 'everyDays'
  | 'everyHours'
  | 'cooldownHours'

export function validateWarmupConfig(config: WarmupConfig): {
  valid: boolean
  errors: WarmupValidationError[]
} {
  const errors: WarmupValidationError[] = []
  if (config.prompt.trim().length > 200) errors.push('prompt')
  if (config.enabled) {
    const anyProviderEnabled = Object.values(config.providers).some(
      rule => rule.enabled && Object.keys(rule.targets).length > 0,
    )
    if (!anyProviderEnabled) errors.push('providers')
    if (config.scheduleMode === 'weekly') {
      if (config.weeklyDays.length === 0) errors.push('weeklyDays')
      if (!validMaintenanceClock(config.runTime)) errors.push('runTime')
    } else if (config.scheduleMode === 'daily') {
      if (!Number.isInteger(config.everyDays) || config.everyDays < 1 || config.everyDays > 30) {
        errors.push('everyDays')
      }
      if (!validMaintenanceClock(config.runTime)) errors.push('runTime')
    } else if (config.scheduleMode === 'hourly') {
      if (!Number.isInteger(config.everyHours) || config.everyHours < 1 || config.everyHours > 168) {
        errors.push('everyHours')
      }
    } else if (config.scheduleMode === 'on_reset') {
      if (!Number.isInteger(config.cooldownHours) || config.cooldownHours < 1 || config.cooldownHours > 168) {
        errors.push('cooldownHours')
      }
    }
  }
  return { valid: errors.length === 0, errors }
}

export function buildWarmupSaveBody(config: WarmupConfig): { config: WarmupConfig } {
  return {
    config: {
      ...config,
      prompt: config.prompt.trim() || '你好',
    },
  }
}

export function summarizeWarmup(config: WarmupConfig): {
  enabled: boolean
  scheduleMode: WarmupScheduleMode
  windowTarget: WarmupWindowTarget
  weeklyDays: number[]
  runTime: string
  everyDays: number
  everyHours: number
  cooldownHours: number
} {
  return {
    enabled: config.enabled,
    scheduleMode: config.scheduleMode,
    windowTarget: config.windowTarget,
    weeklyDays: [...config.weeklyDays],
    runTime: config.runTime,
    everyDays: config.everyDays,
    everyHours: config.everyHours,
    cooldownHours: config.cooldownHours,
  }
}

export type ManualWarmupDraft = {
  accountIds: string[]
  targets: Record<string, Record<string, string>>
  prompt: string
  onlyFullWindow: boolean
  windowTarget: WarmupWindowTarget
}

export function validateManualWarmupDraft(draft: ManualWarmupDraft): {
  valid: boolean
  errors: Array<'accounts' | 'prompt'>
} {
  const errors: Array<'accounts' | 'prompt'> = []
  if (draft.accountIds.filter(id => id.trim()).length === 0) errors.push('accounts')
  if (draft.prompt.trim().length > 200) errors.push('prompt')
  return { valid: errors.length === 0, errors }
}

export function buildManualWarmupPayload(draft: ManualWarmupDraft): {
  accountIds: string[]
  targets: Record<string, Record<string, string>>
  onlyFullWindow: boolean
  windowTarget: WarmupWindowTarget
  prompt: string
} {
  const accountIds: string[] = []
  for (const raw of draft.accountIds) {
    const id = raw.trim()
    if (id && !accountIds.includes(id)) accountIds.push(id)
  }
  const targets: Record<string, Record<string, string>> = {}
  for (const [providerId, groups] of Object.entries(draft.targets || {})) {
    const picked: Record<string, string> = {}
    for (const [groupId, model] of Object.entries(groups || {})) {
      if (groupId.trim() && model.trim()) picked[groupId] = model.trim()
    }
    if (Object.keys(picked).length > 0) targets[providerId] = picked
  }
  return {
    accountIds,
    targets,
    onlyFullWindow: draft.onlyFullWindow,
    windowTarget: draft.windowTarget,
    prompt: draft.prompt.trim() || '你好',
  }
}

/** 从预热配置里取某个提供商被启用的配额组目标（手动预热默认值）。 */
export function manualTargetsForAccounts(
  providers: ReadonlyArray<WarmupProviderOption>,
  accountIds: ReadonlyArray<string>,
  savedRules: Record<string, ProviderWarmupRule>,
): { targets: Record<string, Record<string, string>>; providers: WarmupProviderOption[] } {
  const idSet = new Set(accountIds)
  const pickedProviders: WarmupProviderOption[] = []
  const targets: Record<string, Record<string, string>> = {}
  for (const provider of providers) {
    const accounts = provider.accounts.filter(acc => idSet.has(acc.id) && acc.enabled)
    if (!accounts.length) continue
    pickedProviders.push(provider)
    const saved = savedRules[provider.id]
    const providerTargets: Record<string, string> = {}
    for (const group of provider.groups) {
      const model = saved?.targets?.[group.id] || group.defaultModel || group.models[0] || ''
      if (model) providerTargets[group.id] = model
    }
    if (Object.keys(providerTargets).length > 0) targets[provider.id] = providerTargets
  }
  return { targets, providers: pickedProviders }
}

export type MaintenanceDraft = {
  enabled: boolean
  interval: string
  checkMode?: 'follow' | 'custom'
  autoUpdate?: boolean
}

export function maintenanceDraftFromTask(task: MaintenanceTask): MaintenanceDraft {
  return {
    enabled: task.enabled,
    interval: String(task.interval),
    checkMode: task.id === 'pluginCatalogCheck' ? (task.checkMode === 'follow' ? 'follow' : 'custom') : undefined,
    autoUpdate: task.id === 'pluginCatalogCheck' ? Boolean(task.autoUpdate) : undefined,
  }
}

export function validateMaintenanceDrafts(
  tasks: ReadonlyArray<MaintenanceTask>,
  drafts: Record<string, MaintenanceDraft>,
): { taskId: MaintenanceTaskId; min: number; max: number } | null {
  for (const task of tasks) {
    if (task.id === 'accountWarmup') continue
    const draft = drafts[task.id]
    if (!draft) continue
    if (task.id === 'pluginCatalogCheck' && draft.checkMode === 'follow') continue
    const value = String(draft.interval).trim()
    const numeric = Number(value)
    if (!/^\d+$/.test(value) || numeric < task.min || numeric > task.max) {
      return { taskId: task.id, min: task.min, max: task.max }
    }
  }
  return null
}

export function maintenanceTaskChanged(task: MaintenanceTask, draft: MaintenanceDraft): boolean {
  if (task.id === 'accountWarmup') return task.enabled !== draft.enabled
  const interval = Number(draft.interval)
  if (task.id === 'pluginCatalogCheck') {
    if ((draft.checkMode || 'custom') !== (task.checkMode || 'custom')) return true
    if (Boolean(draft.autoUpdate) !== Boolean(task.autoUpdate)) return true
    if (draft.checkMode === 'follow') return false
    return task.enabled !== draft.enabled || task.interval !== interval
  }
  return task.enabled !== draft.enabled || task.interval !== interval
}

export function buildMaintenanceTaskPatch(task: MaintenanceTask, draft: MaintenanceDraft): MaintenanceTaskPatch {
  if (task.id === 'accountWarmup') return { enabled: draft.enabled }
  if (task.id === 'pluginCatalogCheck') {
    if (draft.checkMode === 'follow') {
      return { checkMode: 'follow', autoUpdate: draft.autoUpdate === true }
    }
    return {
      checkMode: 'custom',
      enabled: draft.enabled,
      interval: Number(draft.interval),
      autoUpdate: draft.autoUpdate === true,
    }
  }
  return { enabled: draft.enabled, interval: Number(draft.interval) }
}
