// 手机端「账号限制器」的纯逻辑（无 React / 浏览器依赖，可由 node --test 直接跑）。
//
// 口径来源：
//   · 桌面 `ui-islands/src/islands/accounts-limiter-types.ts`：字段模型（Join / Metric /
//     Comparison / Window / QuotaSource / Condition / Group / Reading / GroupState / Snapshot）。
//   · 桌面 `accounts-limiter-model.ts`：groupsOf / sourcesOf / modelsOf / limiterHit /
//     conditionText / readingText / expressionText / groupHit。
//   · 桌面 `accounts-limiter-condition.tsx`：blankCondition / draftOf / metricsFor / save 校验。
//   · 桌面 `accounts-dialog-limiter.tsx`：readLimiterChanges / limiterDraftOf。
//   · 桌面 `accounts-limiter-status.tsx`：列表徽标口径（账号已跳过 / N 个模型）。
//   · 桌面 `accounts-batch-dialog.tsx`：批量限制器 payload 形状与校验（limiterMode + limiterGroups）。
//   · 服务端 `core/limiter/types.rs` / `groups.rs`：字段命名与 normalize 校验。
//   · 服务端 `api/accounts.rs`：PATCH /api/accounts/{id} { limiterGroups }；
//     POST /api/accounts/usage/snapshot 返回 limiterStates / quotaSources / limiterModels。

import { t } from './i18n'
import { isCreditUnit, usageUnitLabel } from '../../../ui-shared/usage-readings'

export type LimiterJoin = 'and' | 'or'
export type LimiterMetric = 'remaining' | 'remaining_percent' | 'used' | 'used_percent' | 'tokens' | 'requests'
export type LimiterComparison = 'lt' | 'lte' | 'gte'
export type LimiterReset = 'fixed' | 'rolling' | 'daily' | 'weekly' | 'monthly' | 'total'
export type LimiterAction = 'skip' | 'disable'
export type LimiterTarget = 'models' | 'account'

export type LimiterWindow = {
  reset: LimiterReset
  seconds?: number
  startsAt?: number
  endsAt?: number
  utcOffsetMinutes?: number | null
}

export type QuotaSource = {
  id: string
  label: string
  provider?: string
  channel?: string
  planId?: string
  planName?: string
  models?: string[]
  unit?: string
  remaining?: number | null
  total?: number | null
  used?: number | null
  remainingPercent?: number | null
  startsAt?: number
  endsAt?: number
  resetsAt?: number
  window?: LimiterWindow | null
  unlimited?: boolean
  localEstimate?: boolean
  localOnly?: boolean
}

export type LimiterCondition = {
  join: LimiterJoin
  sourceId: string
  source?: QuotaSource | null
  models: string[]
  metric: LimiterMetric
  comparison: LimiterComparison
  threshold: number
  window?: LimiterWindow | null
}

export type LimiterGroup = {
  enabled: boolean
  action: LimiterAction
  target: LimiterTarget
  conditions: LimiterCondition[]
}

export type LimiterReading = {
  known: boolean
  value: number | null
  hit: boolean
  local: boolean
  models: string[]
  modelValues: Record<string, number>
  windowStart: number
  resetsAt: number
  reason: string
}

export type LimiterGroupState = {
  hit: boolean
  account: boolean
  models: string[]
  conditions: LimiterReading[]
}

export type TokenReading = {
  kind: number
  windowStart: number
  used: number
}

export type LimiterSnapshot = {
  tokenAt?: number
  tokenUsage?: Record<string, TokenReading[]>
  limiterStates?: Record<string, LimiterGroupState[]>
  quotaSources?: Record<string, QuotaSource[]>
  limiterModels?: Record<string, Array<{ id: string; name?: string }>>
  listLimited?: Record<string, boolean>
  partial?: boolean
}

/** 旧版 `limiters` 字段的规则形态（后端公开形态恒为数组）。 */
export type LimiterRule = {
  type: 'balance' | 'token'
  action: LimiterAction
  threshold: number
  period?: number
  reset?: 'fixed' | 'daily'
  enabled?: boolean
}

export type LimiterAccount = {
  id?: string
  provider?: string
  enabled?: boolean
  limiterGroups?: LimiterGroup[]
  limiters?: LimiterRule[]
  [key: string]: unknown
}

export type LimiterModelOption = { id: string; name?: string }

/* ─── 账号 → 条件组 / 快照读取 ─────────────────────────────── */

export function groupsOf(account: LimiterAccount | null | undefined): LimiterGroup[] {
  if (Array.isArray(account?.limiterGroups)) return account.limiterGroups
  const legacy = Array.isArray(account?.limiters) ? account.limiters : []
  return legacy.map(rule => ({
    enabled: rule.enabled !== false,
    action: rule.action,
    target: 'account' as const,
    conditions: [{
      join: 'or' as const,
      sourceId: '',
      models: [],
      threshold: rule.threshold,
      metric: rule.type === 'balance' ? 'remaining' as const : 'tokens' as const,
      comparison: rule.type === 'balance' ? 'lt' as const : 'gte' as const,
      ...(rule.type === 'token'
        ? { window: { reset: rule.reset === 'daily' ? 'daily' as const : 'fixed' as const, seconds: rule.period || 0 } }
        : {}),
    }],
  }))
}

export function sourcesOf(
  account: LimiterAccount | null | undefined,
  snapshot?: LimiterSnapshot | null,
  provider?: string,
): QuotaSource[] {
  const providerId = String(account?.provider || provider || '')
  const sources = account && account.id ? snapshot?.quotaSources?.[account.id] : undefined
  return Array.isArray(sources) ? sources.slice() : [
    { id: 'account', label: t('账号主额度'), provider: providerId },
    { id: 'local', label: t('本地用量保护'), provider: providerId, localOnly: true },
  ]
}

export function modelsOf(
  snapshot?: LimiterSnapshot | null,
  provider?: string,
): Array<{ value: string; label: string }> {
  const providerId = String(provider || '')
  const models = snapshot?.limiterModels?.[providerId] || []
  return models.map(model => ({
    value: model.id,
    label: model.name && model.name !== model.id ? `${model.name}（${model.id}）` : model.id,
  }))
}

export function limiterStatesOf(
  account: LimiterAccount | null | undefined,
  snapshot?: LimiterSnapshot | null,
): LimiterGroupState[] | undefined {
  return account?.id ? snapshot?.limiterStates?.[account.id] : undefined
}

export function statesOf(
  account: LimiterAccount | null | undefined,
  snapshot?: LimiterSnapshot | null,
): LimiterGroupState[] {
  return limiterStatesOf(account, snapshot) || []
}

export function limiterHit(
  account: LimiterAccount | null | undefined,
  states: LimiterGroupState[] | undefined,
  metric?: 'balance' | 'token',
  action: LimiterAction = 'skip',
): boolean {
  if (!account) return false
  const groups = groupsOf(account)
  const live = states || []
  return groups.some((group, index) => group.enabled && group.action === action && Boolean(live[index]?.hit)
    && (!metric || group.conditions.some(condition => metric === 'token'
      ? condition.metric === 'tokens' || condition.metric === 'requests'
      : condition.metric !== 'tokens' && condition.metric !== 'requests')))
}

export type LimiterBadge = {
  /** 命中账号级（target = account）条件组 */
  all: boolean
  /** 被跳过的模型列表（去重） */
  models: string[]
  label: string
  title: string
}

/** 手机端账号列表 / 详情徽标 — 与桌面 `accounts-limiter-status.tsx` 同口径。 */
export function limiterBadgeOf(
  account: LimiterAccount | null | undefined,
  snapshot?: LimiterSnapshot | null,
): LimiterBadge | null {
  if (!account || account.enabled === false) return null
  const states = limiterStatesOf(account, snapshot)
  if (!limiterHit(account, states)) return null
  const groups = groupsOf(account)
  const live = states || []
  const all = groups.some((group, index) => group.action === 'skip' && live[index]?.hit && live[index]?.account)
  const models = [...new Set(groups.flatMap((group, index) =>
    group.action === 'skip' && live[index]?.hit ? (live[index].models || []) : []))]
  const label = all || !models.length
    ? t('限制器 · 账号已跳过')
    : t('限制器 · {n} 个模型', { n: models.length })
  const title = all
    ? t('账号级条件组已触发；点击查看限制器')
    : t('仅跳过命中条件的模型，其他模型仍可转发；点击查看限制器')
  return { all, models, label, title }
}

/* ─── 条件求值与文案 ───────────────────────────────────────── */

export function groupHit(conditions: LimiterCondition[], readings: Array<{ hit: boolean }>): boolean {
  let any = false
  let term = true
  conditions.forEach((condition, index) => {
    if (index > 0 && condition.join === 'or') {
      any ||= term
      term = true
    }
    term &&= readings[index]?.hit === true
  })
  return conditions.length > 0 && (any || term)
}

export function sourceLabel(source: QuotaSource | null | undefined, id = source?.id || 'account'): string {
  if (id === 'local') return t('本地用量保护')
  if (id === 'account' || !id) return isCreditUnit(source?.unit || '') ? t('总积分') : t('账号主额度')
  return source?.label ? t(source.label) : t('账号主额度')
}

export function sourceIdentity(source: QuotaSource): QuotaSource {
  const {
    remaining: _remaining,
    total: _total,
    used: _used,
    remainingPercent: _percent,
    resetsAt: _reset,
    ...identity
  } = source
  return identity
}

export function metricLabel(metric: LimiterMetric): string {
  switch (metric) {
    case 'remaining': return t('剩余额度')
    case 'remaining_percent': return t('剩余比例')
    case 'used': return t('已用额度')
    case 'used_percent': return t('已用比例')
    case 'tokens': return t('本地 Token 消耗')
    case 'requests': return t('本地请求次数')
  }
}

export function tokenCount(value: number): string {
  const api = typeof window !== 'undefined'
    ? (window as unknown as { wbUnits?: { formatTokens?: (value: number) => string } }).wbUnits
    : undefined
  const formatted = typeof api?.formatTokens === 'function' ? api.formatTokens(value) : undefined
  return formatted || value.toLocaleString()
}

export function conditionText(
  condition: LimiterCondition,
  account?: LimiterAccount | null,
  snapshot?: LimiterSnapshot | null,
  provider?: string,
): string {
  const id = condition.sourceId || (condition.metric === 'tokens' || condition.metric === 'requests' ? 'local' : 'account')
  const current = sourcesOf(account, snapshot, provider).find(source => source.id === id)
  const source = sourceLabel(current || condition.source, id)
  const models = condition.models.length ? condition.models.join('、') : t('全部模型')
  const metric = metricLabel(condition.metric)
  const sign = condition.comparison === 'lt' ? '<' : condition.comparison === 'lte' ? '≤' : '≥'
  const unit = condition.metric.endsWith('percent') ? '%' : condition.metric === 'tokens' ? 'Token'
    : condition.metric === 'requests' ? t('次') : usageUnitLabel(current?.unit || condition.source?.unit || '', t)
  const quota = condition.metric === 'tokens' ? tokenCount(condition.threshold) : String(condition.threshold)
  return `${source} · ${models} · ${metric} ${sign} ${quota} ${unit}`.trim()
}

export function readingReason(reason: string | undefined): string {
  switch (reason) {
    case '此额度不属于账号当前使用的通道': return t('此额度不属于账号当前使用的通道')
    case '套餐尚未生效或已经到期': return t('套餐尚未生效或已经到期')
    case '上游额度无上限': return t('上游额度无上限')
    case '统计周期尚未开始或已经结束': return t('统计周期尚未开始或已经结束')
    default: return t('暂无读数')
  }
}

export function readingText(
  reading: LimiterReading | undefined,
  condition: LimiterCondition,
  account?: LimiterAccount | null,
  snapshot?: LimiterSnapshot | null,
): string {
  if (!reading?.known || reading.value === null) return readingReason(reading?.reason)
  const source = sourcesOf(account, snapshot).find(item => item.id === (condition.sourceId || 'account'))
  const unit = usageUnitLabel(source?.unit || condition.source?.unit || '', t)
  const format = (value: number) => condition.metric === 'tokens' ? `${tokenCount(value)} Token`
    : condition.metric.endsWith('percent') ? `${Number(value.toFixed(2))}%`
    : `${Number(value.toFixed(2))} ${condition.metric === 'requests' ? t('次') : unit}`.trim()
  const models = Object.entries(reading.modelValues || {})
  return models.length
    ? models.map(([model, value]) => `${model}：${format(value)}`).join(' · ')
    : format(reading.value)
}

export function expressionText(
  conditions: LimiterCondition[],
  account?: LimiterAccount | null,
  snapshot?: LimiterSnapshot | null,
  provider?: string,
): string {
  const terms: string[][] = []
  conditions.forEach((condition, index) => {
    if (index === 0 || condition.join === 'or') terms.push([])
    terms[terms.length - 1].push(conditionText(condition, account, snapshot, provider))
  })
  return terms
    .map(term => term.length > 1 ? `（${term.join(` ${t('与')} `)}）` : term[0])
    .join(` ${t('或')} `)
}

/* ─── 条件编辑草稿与校验（对齐桌面 accounts-limiter-condition.tsx） ─── */

export type LimiterThresholdUnit = 'unit' | 'wan' | 'yi'

export type LimiterConditionDraft = {
  condition: LimiterCondition
  threshold: string
  unit: LimiterThresholdUnit
  period: string
  anchor: string
  end: string
}

export function metricsFor(source: QuotaSource | undefined): LimiterMetric[] {
  if (!source || source.id === 'local' || source.localOnly) return ['tokens', 'requests']
  if (source.id === 'account') return ['remaining']
  const result: LimiterMetric[] = []
  if (!source.unlimited) {
    if (source.remaining !== null && source.remaining !== undefined) result.push('remaining')
    if (source.used !== null && source.used !== undefined) result.push('used')
    if ((source.remainingPercent !== null && source.remainingPercent !== undefined) || (source.total || 0) > 0) {
      result.push('remaining_percent', 'used_percent')
    }
  }
  if (source.window) result.push('tokens', 'requests')
  return result.length ? result : ['tokens', 'requests']
}

export function blankCondition(providerId = ''): LimiterCondition {
  if (providerId === 'codearts') {
    return {
      join: 'or',
      sourceId: 'account',
      models: [],
      metric: 'remaining',
      comparison: 'lt',
      threshold: 1,
    }
  }
  return {
    join: 'or',
    sourceId: 'local',
    models: [],
    metric: 'tokens',
    comparison: 'gte',
    threshold: 500_000,
    window: { reset: 'daily', utcOffsetMinutes: null },
  }
}

export function dateInputValue(ms: number | undefined): string {
  if (!ms || !Number.isFinite(ms)) return ''
  const date = new Date(ms)
  return new Date(ms - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
}

export function limiterConditionDraftOf(condition: LimiterCondition): LimiterConditionDraft {
  const window = condition.window || condition.source?.window
  const unit: LimiterThresholdUnit = condition.metric === 'tokens' && condition.threshold % 100_000_000 === 0 ? 'yi'
    : condition.metric === 'tokens' && condition.threshold % 10_000 === 0 ? 'wan' : 'unit'
  const sourceId = condition.sourceId
    || (condition.metric === 'tokens' || condition.metric === 'requests' ? 'local' : 'account')
  return {
    condition: {
      ...structuredClone(condition),
      window: window || null,
      sourceId,
    },
    unit,
    threshold: String(condition.threshold / (unit === 'yi' ? 100_000_000 : unit === 'wan' ? 10_000 : 1)),
    period: String(((window)?.seconds || 3600) / 3600),
    anchor: dateInputValue(window?.startsAt),
    end: dateInputValue(window?.endsAt),
  }
}

/**
 * 校验并收敛一条条件（对齐桌面 `LimiterConditionDialog.save`）。
 * 返回的 condition 已带换算后的 threshold / 规整 window / source 身份字段。
 */
export function saveLimiterConditionDraft(
  draft: LimiterConditionDraft,
  source?: QuotaSource | null,
): { condition: LimiterCondition } | { error: string } {
  const condition = draft.condition
  const local = condition.metric === 'tokens' || condition.metric === 'requests'
  const raw = Number(draft.threshold)
  const factor = draft.unit === 'yi' ? 100_000_000 : draft.unit === 'wan' ? 10_000 : 1
  const threshold = condition.metric === 'tokens' ? Math.round(raw * factor) : raw
  if (!draft.threshold.trim() || !Number.isFinite(threshold) || threshold < 0) {
    return { error: t('限制阈值必须是非负有限数字') }
  }
  if (local && (!Number.isSafeInteger(threshold) || threshold <= 0)) {
    return { error: t('本地消耗上限必须是大于 0 的安全整数') }
  }
  if (condition.metric.endsWith('percent') && threshold > 100) {
    return { error: t('百分比阈值必须在 0~100 之间') }
  }
  let window = condition.window
  if (local) {
    window = { ...(window || { reset: 'daily' as const }), reset: window?.reset || 'daily' }
    if (window.reset === 'fixed' || window.reset === 'rolling') {
      const seconds = Math.round(Number(draft.period) * 3600)
      if (!Number.isFinite(seconds) || seconds < 60 || seconds > 2_678_400) {
        return { error: t('统计窗口必须是 1 分钟~31 天') }
      }
      window.seconds = seconds
    }
    if (window.reset === 'total' || window.reset === 'fixed') {
      window.startsAt = draft.anchor ? new Date(draft.anchor).getTime() : 0
      window.endsAt = draft.end ? new Date(draft.end).getTime() : 0
      if (!Number.isFinite(window.startsAt) || !Number.isFinite(window.endsAt)
        || (window.endsAt > 0 && window.endsAt <= window.startsAt)) {
        return { error: t('统计结束时间必须晚于开始时间') }
      }
    }
  } else if (window && window.reset !== 'fixed' && window.reset !== 'rolling'
    && window.reset !== 'daily' && window.reset !== 'weekly' && window.reset !== 'monthly'
    && window.reset !== 'total') {
    window = null
  }
  if (window && window.startsAt !== undefined && !Number.isFinite(window.startsAt)) window.startsAt = 0
  if (window && window.endsAt !== undefined && !Number.isFinite(window.endsAt)) window.endsAt = 0
  return {
    condition: {
      ...condition,
      threshold,
      window,
      source: source && source.id !== 'account' && source.id !== 'local' ? sourceIdentity(source) : null,
    },
  }
}

/** 与桌面 `readLimiterChanges` 同口径：草稿与当前持久化规则一致时返回 null。 */
export function limiterChanges(
  account: LimiterAccount | null | undefined,
  draft: LimiterGroup[],
): { limiterGroups: LimiterGroup[] } | null {
  const current = groupsOf(account)
  return JSON.stringify(draft) === JSON.stringify(current) ? null : { limiterGroups: draft }
}

/* ─── 批量限制器（对齐桌面 accounts-batch-dialog.tsx） ───────── */

export type LimiterBatchMode = 'append' | 'replace' | 'enable' | 'disable' | 'clear'

export const LIMITER_BATCH_MODES: readonly LimiterBatchMode[] = [
  'append',
  'replace',
  'enable',
  'disable',
  'clear',
]

export function limiterBatchModeLabel(mode: LimiterBatchMode): string {
  switch (mode) {
    case 'append': return t('追加规则（保留原有）')
    case 'replace': return t('替换全部规则')
    case 'enable': return t('启用全部规则')
    case 'disable': return t('停用全部规则')
    case 'clear': return t('清空全部规则')
  }
}

/** 批量动作的动词（与桌面 accounts-batch-dialog 的 `verb` 一致）。 */
export function limiterBatchVerb(mode: LimiterBatchMode): string {
  return mode === 'append' ? t('追加限制规则') : limiterBatchModeLabel(mode)
}

export function limiterBatchNeedsRules(mode: LimiterBatchMode): boolean {
  return mode === 'append' || mode === 'replace'
}

export function batchNeedsBalance(groups: readonly LimiterGroup[]): boolean {
  return groups.some(group => group.conditions.some(condition =>
    condition.metric !== 'tokens' && condition.metric !== 'requests'))
}

/** 跨账号批量只允许通用额度 / 本地保护条件（套餐实例不能复制到别的账号）。 */
export function validateLimiterGroupsForBatch(
  groups: readonly LimiterGroup[] | null | undefined,
): { value: LimiterGroup[] } | { error: string } {
  if (!groups || groups.length === 0) {
    return { error: t('请至少添加一条限制规则；清空请使用清空操作') }
  }
  if (groups.length > 64) return { error: t('最多添加 64 个限制条件组') }
  for (const group of groups) {
    if (!Array.isArray(group.conditions) || group.conditions.length === 0 || group.conditions.length > 32) {
      return { error: t('每个条件组必须有 1~32 条条件') }
    }
    if (group.conditions.some(condition =>
      condition.sourceId !== '' && condition.sourceId !== 'local' && condition.sourceId !== 'account')) {
      return { error: t('套餐实例不能跨账号复制，请改用通用额度或本地保护条件') }
    }
    for (const condition of group.conditions) {
      if (!Number.isFinite(condition.threshold) || condition.threshold < 0) {
        return { error: t('限制阈值必须是非负有限数字') }
      }
      if ((condition.metric === 'tokens' || condition.metric === 'requests')
        && (!Number.isSafeInteger(condition.threshold) || condition.threshold <= 0)) {
        return { error: t('本地消耗上限必须是大于 0 的安全整数') }
      }
      if (condition.metric.endsWith('percent') && condition.threshold > 100) {
        return { error: t('百分比阈值必须在 0~100 之间') }
      }
      if ((condition.metric === 'tokens' || condition.metric === 'requests')
        && !condition.window && !condition.source?.window) {
        return { error: t('本地消耗条件必须选择统计周期') }
      }
    }
  }
  return { value: structuredClone(groups.map(group => ({ ...group }))) }
}

export function buildBatchLimiterFields(
  mode: LimiterBatchMode,
  groups: readonly LimiterGroup[],
): { fields: { limiterMode: LimiterBatchMode; limiterGroups?: LimiterGroup[] } } | { error: string } {
  if (!LIMITER_BATCH_MODES.includes(mode)) return { error: t('该动作不走批量接口') }
  const fields: { limiterMode: LimiterBatchMode; limiterGroups?: LimiterGroup[] } = { limiterMode: mode }
  if (limiterBatchNeedsRules(mode)) {
    const validated = validateLimiterGroupsForBatch(groups)
    if ('error' in validated) return validated
    fields.limiterGroups = validated.value
  }
  return { fields }
}
