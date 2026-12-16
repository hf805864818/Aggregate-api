/**
 * 手机端账号设置其余字段的纯逻辑（N-04 / N-08）。
 *
 * 覆盖：失败后允许换号、Codex 推理速度档位、请求标识 User-Agent 可编辑判定、
 * 查询设置草稿（间隔 / 调度模式 / 整轮时限 / 失败重试）、限制器规则组（与服务端
 * `core::limiter::normalize_groups` 同形）、添加账号初始设置 payload 组装。
 *
 * 字段名与桌面端 `accounts-settings-dialog.tsx` / `add-account-settings.tsx` 及
 * 服务端 `store_crud.rs` 的 INITIAL_SETTING_KEYS 逐字一致。
 */

import { t } from './i18n'

export type UsageScheduleMode = 'global' | 'fixed'

export type UsageQuerySettings = {
  enabled: boolean
  interval: number
  retries: number
  timeoutSeconds: number
  scheduleMode: UsageScheduleMode
}

export const USAGE_QUERY_MIN_SECONDS = 30
export const USAGE_QUERY_MAX_SECONDS = 86_400
export const USAGE_QUERY_DEFAULT_INTERVAL = 600
export const USAGE_QUERY_DEFAULT_RETRIES = 3
export const USAGE_QUERY_MAX_RETRIES = 10
export const USAGE_QUERY_DEFAULT_TIMEOUT = 60
export const USAGE_QUERY_MIN_TIMEOUT = 15
export const USAGE_QUERY_MAX_TIMEOUT = 180

export const ACCOUNT_CONCURRENCY_MAX = 999
export const ACCOUNT_RPM_MAX = 100_000
export const ACCOUNT_RPM_WAIT_DEFAULT = 60
export const ACCOUNT_RPM_WAIT_MAX = 300

export type UsageIntervalUnit = 'seconds' | 'minutes' | 'hours'

const UNIT_SECONDS: Record<UsageIntervalUnit, number> = {
  seconds: 1,
  minutes: 60,
  hours: 3600,
}

export function normalizeUsageScheduleMode(value: unknown): UsageScheduleMode {
  return value === 'fixed' ? 'fixed' : 'global'
}

/** 与服务端 / 桌面端 usageQueryOf 同口径的读侧归一。 */
export function usageQueryOf(account: { usageQuery?: Partial<UsageQuerySettings> } | null | undefined): UsageQuerySettings {
  const config = account?.usageQuery
  const enabled = config?.enabled === undefined ? true : config.enabled === true
  const interval = Number(config?.interval) || 0
  const valid = interval >= USAGE_QUERY_MIN_SECONDS && interval <= USAGE_QUERY_MAX_SECONDS
  const retries = config?.retries
  const timeout = config?.timeoutSeconds
  return {
    enabled,
    interval: enabled && !valid ? USAGE_QUERY_DEFAULT_INTERVAL : interval,
    retries: typeof retries === 'number' && Number.isInteger(retries) && retries >= 0 && retries <= USAGE_QUERY_MAX_RETRIES
      ? retries
      : USAGE_QUERY_DEFAULT_RETRIES,
    timeoutSeconds: typeof timeout === 'number' && Number.isInteger(timeout)
      && timeout >= USAGE_QUERY_MIN_TIMEOUT && timeout <= USAGE_QUERY_MAX_TIMEOUT
      ? timeout
      : USAGE_QUERY_DEFAULT_TIMEOUT,
    scheduleMode: normalizeUsageScheduleMode(config?.scheduleMode),
  }
}

export function splitUsageInterval(seconds: number): { value: string; unit: UsageIntervalUnit } {
  if (seconds > 0 && seconds % 3600 === 0) return { value: String(seconds / 3600), unit: 'hours' }
  if (seconds > 0 && seconds % 60 === 0) return { value: String(seconds / 60), unit: 'minutes' }
  if (seconds > 0) return { value: String(seconds), unit: 'seconds' }
  return { value: '10', unit: 'minutes' }
}

export type UsageDraft = {
  enabled: boolean
  intervalInput: string
  unit: UsageIntervalUnit
  retriesInput: string
  timeoutInput: string
  scheduleMode: UsageScheduleMode
}

export function usageDraftOf(account: { usageQuery?: Partial<UsageQuerySettings> } | null | undefined): UsageDraft {
  const normalized = usageQueryOf(account)
  const intervalDraft = splitUsageInterval(normalized.enabled ? normalized.interval : 0)
  return {
    enabled: normalized.enabled,
    intervalInput: intervalDraft.value,
    unit: intervalDraft.unit,
    retriesInput: String(normalized.retries),
    timeoutInput: String(normalized.timeoutSeconds),
    scheduleMode: normalized.scheduleMode,
  }
}

export type UsageReadResult =
  | { value: UsageQuerySettings; error?: undefined }
  | { error: string; value?: undefined }

/** 草稿 → 完整 usageQuery；error 为可翻译的中文源串（UI 里直接用 t(error) 展示固定集合）。 */
export function readUsageDraft(draft: UsageDraft): UsageReadResult {
  const retries = Number(draft.retriesInput)
  if (!draft.retriesInput.trim() || !Number.isInteger(retries) || retries < 0 || retries > USAGE_QUERY_MAX_RETRIES) {
    return { error: '失败重试次数必须是 0~{max} 的整数' }
  }
  const timeoutSeconds = Number(draft.timeoutInput || String(USAGE_QUERY_DEFAULT_TIMEOUT))
  if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < USAGE_QUERY_MIN_TIMEOUT || timeoutSeconds > USAGE_QUERY_MAX_TIMEOUT) {
    return { error: '整轮查询时限必须是 15~180 秒的整数' }
  }
  const scheduleMode = normalizeUsageScheduleMode(draft.scheduleMode)
  if (!draft.enabled) {
    return { value: { enabled: false, interval: 0, retries, timeoutSeconds, scheduleMode } }
  }
  const input = Number(draft.intervalInput)
  const seconds = Math.round(input * UNIT_SECONDS[draft.unit])
  if (!Number.isFinite(input) || input <= 0) return { error: '请填写查询间隔' }
  if (seconds < USAGE_QUERY_MIN_SECONDS || seconds > USAGE_QUERY_MAX_SECONDS) {
    return { error: '查询间隔必须是 {min} 秒 ~ 24 小时' }
  }
  return { value: { enabled: true, interval: seconds, retries, timeoutSeconds, scheduleMode } }
}

export function usageDraftIsDefault(draft: UsageDraft): boolean {
  const normalized = usageQueryOf(null)
  return draft.enabled === normalized.enabled
    && draft.retriesInput.trim() === String(normalized.retries)
    && draft.timeoutInput.trim() === String(normalized.timeoutSeconds)
    && normalizeUsageScheduleMode(draft.scheduleMode) === normalized.scheduleMode
    && (() => {
      const input = Number(draft.intervalInput)
      const seconds = Math.round(input * UNIT_SECONDS[draft.unit])
      return seconds === normalized.interval
    })()
}

/** 账号设置里保存查询设置：与账号现值相同返回 null（不产生无意义变更）。 */
export function readUsageChanges(
  account: { usageQuery?: Partial<UsageQuerySettings> },
  draft: UsageDraft,
): { patch: { usageQuery: UsageQuerySettings } } | { error: string } | null {
  const result = readUsageDraft(draft)
  if (result.error) return { error: result.error }
  const next = result.value!
  const current = usageQueryOf(account)
  const sameMode = normalizeUsageScheduleMode(next.scheduleMode) === normalizeUsageScheduleMode(current.scheduleMode)
  if (
    next.enabled === current.enabled
    && next.retries === current.retries
    && next.timeoutSeconds === current.timeoutSeconds
    && (next.enabled ? next.interval === current.interval && sameMode : true)
  ) {
    return null
  }
  return {
    patch: {
      usageQuery: {
        enabled: next.enabled,
        interval: next.enabled ? next.interval : current.interval,
        retries: next.retries,
        timeoutSeconds: next.timeoutSeconds,
        scheduleMode: next.enabled ? next.scheduleMode : current.scheduleMode,
      },
    },
  }
}

/* ─── 转发行为字段（N-04） ───────────────────────────────── */

export type CodexServiceTier = '' | 'default' | 'priority' | 'ultrafast'

export const CODEX_SERVICE_TIER_OPTIONS: ReadonlyArray<{ value: CodexServiceTier; label: string }> = [
  { value: '', label: '跟随默认' },
  { value: 'default', label: '标准 (Standard)' },
  { value: 'priority', label: '快速 (Fast)' },
  { value: 'ultrafast', label: '超高速 (Ultrafast)' },
]

export function normalizeCodexServiceTier(value: unknown): CodexServiceTier {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim().toLowerCase()
  if (trimmed === 'default' || trimmed === 'priority' || trimmed === 'ultrafast') return trimmed
  return ''
}

export function codexServiceTierLabel(value: unknown): string {
  const tier = normalizeCodexServiceTier(value)
  return CODEX_SERVICE_TIER_OPTIONS.find(item => item.value === tier)?.label || CODEX_SERVICE_TIER_OPTIONS[0].label
}

export type ProviderLike = {
  id?: string
  userAgentOverridable?: boolean
  presetKey?: string
  clientEmulation?: string
  baseUrl?: string
  headers?: Record<string, string>
  quirks?: { headers?: Record<string, string>; urlSuffix?: string }
}

export type AccountForwardingSource = {
  provider?: string
  allowRouteSkip?: boolean
  codexServiceTier?: string
  userAgent?: string
  userAgentOverridable?: boolean
}

export type ForwardingDraft = {
  allowRouteSkip: boolean
  codexServiceTier: string
  userAgent: string
}

export function forwardingDraftOf(account: AccountForwardingSource): ForwardingDraft {
  return {
    allowRouteSkip: account.allowRouteSkip !== false,
    codexServiceTier: normalizeCodexServiceTier(account.codexServiceTier),
    userAgent: String(account.userAgent || ''),
  }
}

/** 与桌面端 `userAgentEditable(provider)` 同口径：账号 / 提供商摘要明示可覆盖才开放。 */
export function accountUserAgentEditable(
  account: AccountForwardingSource,
  providers?: ReadonlyArray<{ id?: string; userAgentOverridable?: boolean }> | null,
): boolean {
  if (typeof account.userAgentOverridable === 'boolean') return account.userAgentOverridable
  const provider = account.provider || ''
  const hit = providers?.find(item => item.id === provider)
  return hit?.userAgentOverridable === true
}

/** 新建自定义提供商前（尚无 provider id）判定 UA 是否可覆盖，对齐桌面 customUserAgentEditable。 */
export function customProviderUserAgentEditable(provider: ProviderLike | null | undefined): boolean {
  if (!provider) return true
  if (provider.userAgentOverridable !== undefined) return provider.userAgentOverridable
  if (
    provider.clientEmulation === 'opencode'
    && String(provider.baseUrl || '').trim().replace(/\/+$/, '').toLowerCase() !== 'https://opencode.ai/zen/go/v1'
  ) {
    return false
  }
  const headers = Object.entries(provider.headers || provider.quirks?.headers || {})
  return !(
    headers.some(([name, value]) => name.toLowerCase() === 'x-client-type' && value === 'cline-sdk')
    && headers.some(([name, value]) => name.toLowerCase() === 'user-agent' && value.startsWith('Cline/'))
  )
}

export function isCodexProvider(provider: string | undefined | null): boolean {
  return provider === 'codex-subscription'
}

export type ForwardingPatch = {
  allowRouteSkip?: boolean
  codexServiceTier?: CodexServiceTier
  userAgent?: string
}

/** 只提交真的改过的字段，避免每次保存多出无意义的变更日志。 */
export function buildForwardingPatch(
  account: AccountForwardingSource,
  draft: ForwardingDraft,
  options: { uaEditable: boolean },
): ForwardingPatch {
  const patch: ForwardingPatch = {}
  const currentSkip = account.allowRouteSkip !== false
  if (draft.allowRouteSkip !== currentSkip) patch.allowRouteSkip = draft.allowRouteSkip
  if (isCodexProvider(account.provider)) {
    const nextTier = normalizeCodexServiceTier(draft.codexServiceTier)
    if (nextTier !== normalizeCodexServiceTier(account.codexServiceTier)) patch.codexServiceTier = nextTier
  }
  if (options.uaEditable) {
    const nextUa = draft.userAgent.trim()
    if (nextUa !== String(account.userAgent || '').trim()) patch.userAgent = nextUa
  }
  return patch
}

/* ─── 限制器规则组（N-08，服务端 core::limiter 同形） ─────── */

export type LimiterMetric = 'remaining' | 'remaining_percent' | 'used' | 'used_percent' | 'tokens' | 'requests'
export type LimiterComparison = 'lt' | 'lte' | 'gte'
export type LimiterWindow = {
  reset: 'fixed' | 'rolling' | 'daily' | 'weekly' | 'monthly' | 'total'
  seconds?: number
  startsAt?: number
  endsAt?: number
  utcOffsetMinutes?: number | null
}
export type LimiterCondition = {
  join: 'and' | 'or'
  sourceId: string
  models: string[]
  metric: LimiterMetric
  comparison: LimiterComparison
  threshold: number
  window?: LimiterWindow | null
}
export type LimiterGroup = {
  enabled: boolean
  action: 'skip' | 'disable'
  target: 'models' | 'account'
  conditions: LimiterCondition[]
}

export const LIMITER_METRIC_OPTIONS: ReadonlyArray<{ value: LimiterMetric; label: string }> = [
  { value: 'remaining', label: '剩余额度' },
  { value: 'remaining_percent', label: '剩余比例' },
  { value: 'used', label: '已用额度' },
  { value: 'used_percent', label: '已用比例' },
  { value: 'tokens', label: '本地 Token 消耗' },
  { value: 'requests', label: '本地请求次数' },
]

export const LIMITER_COMPARISON_OPTIONS: ReadonlyArray<{ value: LimiterComparison; label: string }> = [
  { value: 'lt', label: '<' },
  { value: 'lte', label: '≤' },
  { value: 'gte', label: '≥' },
]

const LIMITER_METRICS = new Set(LIMITER_METRIC_OPTIONS.map(item => item.value))
const LIMITER_COMPARISONS = new Set(LIMITER_COMPARISON_OPTIONS.map(item => item.value))

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export function normalizeLimiterGroups(raw: unknown): LimiterGroup[] {
  if (!Array.isArray(raw)) return []
  const out: LimiterGroup[] = []
  for (const item of raw) {
    if (!isRecord(item)) continue
    const conditions: LimiterCondition[] = []
    if (Array.isArray(item.conditions)) {
      for (const rawCondition of item.conditions) {
        if (!isRecord(rawCondition)) continue
        const metric = rawCondition.metric
        const comparison = rawCondition.comparison
        const threshold = Number(rawCondition.threshold)
        if (typeof metric !== 'string' || !LIMITER_METRICS.has(metric as LimiterMetric)) continue
        if (typeof comparison !== 'string' || !LIMITER_COMPARISONS.has(comparison as LimiterComparison)) continue
        if (!Number.isFinite(threshold)) continue
        const models = Array.isArray(rawCondition.models)
          ? rawCondition.models.filter((m): m is string => typeof m === 'string' && m.trim().length > 0)
          : []
        const condition: LimiterCondition = {
          join: rawCondition.join === 'or' ? 'or' : 'and',
          sourceId: typeof rawCondition.sourceId === 'string' ? rawCondition.sourceId : '',
          models,
          metric: metric as LimiterMetric,
          comparison: comparison as LimiterComparison,
          threshold,
        }
        if (rawCondition.window && isRecord(rawCondition.window)) {
          const reset = rawCondition.window.reset
          if (typeof reset === 'string') {
            condition.window = { ...(rawCondition.window as LimiterWindow), reset: reset as LimiterWindow['reset'] }
          }
        } else if (rawCondition.window === null) {
          condition.window = null
        }
        conditions.push(condition)
      }
    }
    if (!conditions.length) continue
    out.push({
      enabled: item.enabled !== false,
      action: item.action === 'disable' ? 'disable' : 'skip',
      target: item.target === 'models' ? 'models' : 'account',
      conditions,
    })
  }
  return out
}

/** 新建一条最常用的账号级规则：剩余额度 < 阈值 时跳过（可改指标 / 比较符 / 动作）。 */
export function makeLimiterGroup(input: {
  metric?: LimiterMetric
  comparison?: LimiterComparison
  threshold: number | string
  action?: 'skip' | 'disable'
  enabled?: boolean
  target?: 'models' | 'account'
  join?: 'and' | 'or'
}): { group: LimiterGroup; error?: undefined } | { error: string; group?: undefined } {
  if (typeof input.threshold === 'string' && !input.threshold.trim()) return { error: t('阈值必须是非负数字') }
  const threshold = Number(input.threshold)
  if (!Number.isFinite(threshold) || threshold < 0) return { error: t('阈值必须是非负数字') }
  const metric = input.metric && LIMITER_METRICS.has(input.metric) ? input.metric : 'remaining'
  const comparison = input.comparison && LIMITER_COMPARISONS.has(input.comparison) ? input.comparison : 'lt'
  const group: LimiterGroup = {
    enabled: input.enabled !== false,
    action: input.action === 'disable' ? 'disable' : 'skip',
    target: input.target === 'models' ? 'models' : 'account',
    conditions: [{
      join: input.join === 'or' ? 'or' : 'and',
      sourceId: '',
      models: [],
      metric,
      comparison,
      threshold,
    }],
  }
  return { group }
}

/* ─── 添加账号初始设置 payload（N-08） ───────────────────── */

export type AddAccountSettingsDraft = {
  enabled: boolean
  allowRouteSkip: boolean
  maxConcurrentInput: string
  maxRpmInput: string
  rpmWaitInput: string
  userAgent: string
  usage: UsageDraft
  limiterGroups: LimiterGroup[]
  proxyDirty: boolean
}

export function initialAddAccountSettingsDraft(): AddAccountSettingsDraft {
  return {
    enabled: true,
    allowRouteSkip: true,
    maxConcurrentInput: '0',
    maxRpmInput: '0',
    rpmWaitInput: String(ACCOUNT_RPM_WAIT_DEFAULT),
    userAgent: '',
    usage: usageDraftOf(null),
    limiterGroups: [],
    proxyDirty: false,
  }
}

export type AddSettingsPane = 'forwarding' | 'query' | 'limiter' | 'network'

export type AddSettingsBuildResult =
  | { payload: Record<string, unknown>; error?: undefined; pane?: undefined }
  | { error: string; pane: AddSettingsPane; payload?: undefined }

export function buildAddAccountSettingsPayload(
  draft: AddAccountSettingsDraft,
  options: {
    uaEditable: boolean
    supportsUsage?: boolean
    proxy?: unknown
    balanceQuery?: Record<string, string> | null
  },
): AddSettingsBuildResult {
  const payload: Record<string, unknown> = {}
  const conc = Number(draft.maxConcurrentInput.trim())
  if (
    !draft.maxConcurrentInput.trim()
    || !Number.isFinite(conc)
    || !Number.isInteger(conc)
    || conc < 0
    || conc > ACCOUNT_CONCURRENCY_MAX
  ) {
    return { error: '并发上限必须是 0~{max} 的整数', pane: 'forwarding' }
  }
  const rpm = Number(draft.maxRpmInput.trim() || '0')
  if (!Number.isFinite(rpm) || !Number.isInteger(rpm) || rpm < 0 || rpm > ACCOUNT_RPM_MAX) {
    return { error: '请求速率上限必须是 0~{max} 的整数', pane: 'forwarding' }
  }
  const rpmWait = Number(draft.rpmWaitInput.trim() || '0')
  if (!Number.isFinite(rpmWait) || !Number.isInteger(rpmWait) || rpmWait < 0 || rpmWait > ACCOUNT_RPM_WAIT_MAX) {
    return { error: '超速最长等待必须是 0~{max} 的整数秒', pane: 'forwarding' }
  }
  if (!draft.enabled) payload.enabled = false
  if (!draft.allowRouteSkip) payload.allowRouteSkip = false
  if (conc > 0) payload.maxConcurrent = conc
  if (rpm > 0) payload.maxRpm = rpm
  if (rpmWait !== ACCOUNT_RPM_WAIT_DEFAULT) payload.rpmWaitSeconds = rpmWait
  if (options.uaEditable && draft.userAgent.trim()) payload.userAgent = draft.userAgent.trim()

  if (options.supportsUsage !== false) {
    const usage = readUsageDraft(draft.usage)
    if (usage.error) return { error: usage.error, pane: 'query' }
    if (!usageDraftIsDefault(draft.usage)) payload.usageQuery = usage.value
  }
  if (options.balanceQuery && Object.keys(options.balanceQuery).length) {
    payload.balanceQuery = options.balanceQuery
  }
  const limiterGroups = normalizeLimiterGroups(draft.limiterGroups)
  if (limiterGroups.length) payload.limiterGroups = limiterGroups
  if (draft.proxyDirty) payload.proxy = options.proxy ?? null
  return { payload }
}
