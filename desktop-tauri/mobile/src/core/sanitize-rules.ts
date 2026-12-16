import { t } from './i18n'

/**
 * 手机端「关键词替换」纯逻辑层。
 *
 * 与桌面 `ui-islands/src/islands/settings-sanitize-model.ts` 同一套服务端契约
 * （`GET/PUT /api/sanitize`），不依赖 React / DOM，便于 `node --test` 覆盖。
 */

export const SANITIZE_ROLES = ['system', 'developer', 'user', 'assistant', 'tool', 'function'] as const
export type SanitizeRole = typeof SANITIZE_ROLES[number]

export function isSanitizeRole(value: unknown): value is SanitizeRole {
  return SANITIZE_ROLES.some(role => role === value)
}

export type SanitizeRule = {
  id: string
  name: string
  enabled: boolean
  matchType: 'literal' | 'regex'
  pattern: string
  replacement: string
  repeat: boolean
  /** 空列表沿用旧规则的全字段行为；指定角色时只改对应消息的正文。 */
  roles: SanitizeRole[]
}

export type SanitizePatch = {
  sanitizeBlacklistFingerprints?: boolean
  /** null 恢复内置词表，[] 显式清空，缺失保持原值。 */
  sanitizeFingerprintRules?: (Omit<SanitizeRule, 'roles'> & { roles?: SanitizeRole[] })[] | null
  /** null 恢复默认范围，[] 表示全部提供商（包含之后新增的提供商）。 */
  sanitizeFingerprintProviders?: string[] | null
}

export type SanitizeState = {
  status: 'loading' | 'ready' | 'unavailable'
  on: boolean
  rules: SanitizeRule[]
  defaults: SanitizeRule[]
  providers: string[]
  defaultProviders: string[]
  options: { id: string; label: string }[]
  customRules: boolean
  saved: boolean
  editable: boolean
  roleScopeEditable: boolean
  limits: { maxRules: number; maxNameChars: number; maxPatternChars: number; maxReplacementChars: number }
}

export type SanitizeDraft = {
  on: boolean
  rules: SanitizeRule[]
  scope: 'all' | 'selected'
  providers: string[]
  restoreRules: boolean
  restoreProviders: boolean
}

export const INITIAL_SANITIZE: SanitizeState = {
  status: 'loading',
  on: false,
  rules: [],
  defaults: [],
  providers: [],
  defaultProviders: ['workbuddy', 'workbuddy-intl'],
  options: [],
  customRules: false,
  saved: true,
  editable: false,
  roleScopeEditable: false,
  limits: { maxRules: 200, maxNameChars: 128, maxPatternChars: 4096, maxReplacementChars: 4096 },
}

function readRules(value: unknown): SanitizeRule[] | null {
  if (!Array.isArray(value)) return null
  const rules: SanitizeRule[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object') return null
    const rule = item as Record<string, unknown>
    if (
      typeof rule.id !== 'string'
      || typeof rule.name !== 'string'
      || typeof rule.pattern !== 'string'
      || typeof rule.replacement !== 'string'
      || typeof rule.enabled !== 'boolean'
      || (rule.matchType !== 'literal' && rule.matchType !== 'regex')
    ) return null
    if (
      rule.roles !== undefined
      && (!Array.isArray(rule.roles) || !rule.roles.every(isSanitizeRole))
    ) return null
    const roles = Array.isArray(rule.roles) ? rule.roles.filter(isSanitizeRole) : []
    rules.push({
      id: rule.id,
      name: rule.name,
      enabled: rule.enabled,
      matchType: rule.matchType,
      pattern: rule.pattern,
      replacement: rule.replacement,
      repeat: rule.repeat === true,
      roles: SANITIZE_ROLES.filter(role => roles.includes(role)),
    })
  }
  return rules
}

export function sanitizeStateFrom(data: unknown, previous: SanitizeState): SanitizeState {
  if (
    !data || typeof data !== 'object'
    || typeof (data as Record<string, unknown>).sanitizeBlacklistFingerprints !== 'boolean'
  ) {
    return { ...previous, status: 'unavailable' }
  }
  const record = data as Record<string, unknown>
  const rules = readRules(record.sanitizeFingerprintRules)
  const defaults = readRules(record.defaultRules)
  const providers = Array.isArray(record.sanitizeFingerprintProviders)
    ? record.sanitizeFingerprintProviders.filter((id): id is string => typeof id === 'string')
    : []
  const defaultProviders = Array.isArray(record.defaultProviders)
    ? record.defaultProviders.filter((id): id is string => typeof id === 'string')
    : INITIAL_SANITIZE.defaultProviders
  const options: SanitizeState['options'] = []
  if (Array.isArray(record.providerOptions)) {
    for (const item of record.providerOptions) {
      if (!item || typeof item !== 'object') continue
      const option = item as Record<string, unknown>
      if (typeof option.id === 'string') {
        options.push({ id: option.id, label: typeof option.label === 'string' ? option.label : option.id })
      }
    }
  }
  for (const id of providers) {
    if (!options.some(option => option.id === id)) options.push({ id, label: id })
  }
  const limits = { ...INITIAL_SANITIZE.limits }
  if (record.limits && typeof record.limits === 'object') {
    for (const key of Object.keys(limits) as (keyof typeof limits)[]) {
      const value = (record.limits as Record<string, unknown>)[key]
      if (typeof value === 'number' && Number.isInteger(value) && value > 0) limits[key] = value
    }
  }
  const roleOptions = record.roleOptions
  return {
    status: 'ready',
    on: record.sanitizeBlacklistFingerprints === true,
    rules: rules ?? [],
    defaults: defaults ?? [],
    providers,
    defaultProviders: defaultProviders.length ? defaultProviders : INITIAL_SANITIZE.defaultProviders,
    options,
    customRules: record.customRules === true,
    saved: record.saved !== false,
    editable: rules !== null && defaults !== null && Array.isArray(record.sanitizeFingerprintProviders),
    roleScopeEditable: Array.isArray(roleOptions)
      && SANITIZE_ROLES.every(role => roleOptions.includes(role)),
    limits,
  }
}

export function initialSanitizeDraft(state: SanitizeState): SanitizeDraft {
  return {
    on: state.on,
    rules: state.rules.map(rule => ({ ...rule, roles: [...rule.roles] })),
    scope: state.providers.length ? 'selected' : 'all',
    providers: [...state.providers],
    restoreRules: false,
    restoreProviders: false,
  }
}

export function sameRules(left: readonly SanitizeRule[], right: readonly SanitizeRule[]): boolean {
  return left.length === right.length && left.every((rule, index) => {
    const other = right[index]
    return (
      rule.id === other.id
      && rule.name === other.name
      && rule.enabled === other.enabled
      && rule.matchType === other.matchType
      && rule.pattern === other.pattern
      && rule.replacement === other.replacement
      && rule.repeat === other.repeat
      && rule.roles.length === other.roles.length
      && rule.roles.every(role => other.roles.includes(role))
    )
  })
}

function sameProviderSet(left: readonly string[], right: readonly string[]): boolean {
  const a = [...new Set(left)].sort()
  const b = [...new Set(right)].sort()
  return a.length === b.length && a.every((item, index) => item === b[index])
}

/** 校验单条规则；与桌面同文案、同上限。 */
export function validateSanitizeRule(rule: SanitizeRule, limits: SanitizeState['limits']): string {
  const length = (text: string) => Array.from(text).length
  if (!rule.name.trim() || length(rule.name.trim()) > limits.maxNameChars) {
    return t('规则名称不能为空，且最多 {max} 个字符', { max: limits.maxNameChars })
  }
  if (!rule.pattern.trim() || length(rule.pattern) > limits.maxPatternChars) {
    return t('匹配内容不能为空，且最多 {max} 个字符', { max: limits.maxPatternChars })
  }
  if (length(rule.replacement) > limits.maxReplacementChars) {
    return t('替换内容最多 {max} 个字符', { max: limits.maxReplacementChars })
  }
  return ''
}

/** 零宽字符用可见转义展示，编辑框仍保存原文，避免默认匹配内容被误读。 */
export function visibleRuleText(text: string): string {
  return text.replace(/\u200b/g, '\\u{200b}')
}

export function sanitizeRuleForApply(rule: SanitizeRule): SanitizeRule {
  const roles = SANITIZE_ROLES.filter(role => rule.roles.includes(role))
  const emptyReplacement = rule.replacement === ''
  return {
    ...rule,
    name: rule.name.trim(),
    roles,
    repeat: rule.matchType === 'regex' && emptyReplacement && rule.repeat === true,
  }
}

export function newSanitizeRule(): SanitizeRule {
  return {
    id: `rule-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`,
    name: '',
    enabled: true,
    matchType: 'literal',
    pattern: '',
    replacement: '',
    repeat: false,
    roles: [],
  }
}

export function moveSanitizeRule(
  rules: readonly SanitizeRule[],
  index: number,
  offset: number,
): SanitizeRule[] {
  const next = [...rules]
  const target = index + offset
  if (index < 0 || index >= next.length || target < 0 || target >= next.length) return next
  const moved = next[index]
  next[index] = next[target]
  next[target] = moved
  return next
}

export function sanitizeRulesPayload(rules: readonly SanitizeRule[]): NonNullable<SanitizePatch['sanitizeFingerprintRules']> {
  return rules.map(rule => {
    const { roles, ...rest } = sanitizeRuleForApply(rule)
    return roles.length ? { ...rest, roles } : rest
  })
}

export function sanitizeDraftError(draft: SanitizeDraft, state: SanitizeState): string {
  if (!state.editable) return ''
  if (!draft.restoreRules) {
    if (draft.rules.length > state.limits.maxRules) {
      return t('替换规则最多 {max} 条', { max: state.limits.maxRules })
    }
    for (const rule of draft.rules) {
      const message = validateSanitizeRule(rule, state.limits)
      if (message) return `${rule.name.trim() || t('未命名规则')}：${message}`
    }
  }
  if (!draft.restoreProviders && draft.scope === 'selected' && draft.providers.length === 0) {
    return t('请至少选择一个提供商')
  }
  return ''
}

/** 生成最小 PUT 补丁：只带真正改动的字段；恢复默认走 null 语义。 */
export function computeSanitizeSavePatch(state: SanitizeState, draft: SanitizeDraft): SanitizePatch {
  const patch: SanitizePatch = {}
  if (draft.on !== state.on) patch.sanitizeBlacklistFingerprints = draft.on
  if (state.editable) {
    if (draft.restoreRules) {
      patch.sanitizeFingerprintRules = null
    } else if (!sameRules(draft.rules, state.rules)) {
      patch.sanitizeFingerprintRules = sanitizeRulesPayload(draft.rules)
    }
    if (draft.restoreProviders) {
      patch.sanitizeFingerprintProviders = null
    } else {
      const selected = draft.scope === 'all' ? [] : draft.providers.map(id => id.trim().toLowerCase()).filter(Boolean)
      if (!sameProviderSet(selected, state.providers)) {
        patch.sanitizeFingerprintProviders = selected
      }
    }
  }
  return patch
}

export function sanitizePatchEmpty(patch: SanitizePatch): boolean {
  return !(
    patch.sanitizeBlacklistFingerprints !== undefined
    || patch.sanitizeFingerprintRules !== undefined
    || patch.sanitizeFingerprintProviders !== undefined
  )
}

export function isDefaultRulesLabel(state: SanitizeState, draft: SanitizeDraft): boolean {
  return draft.restoreRules || (!state.customRules && sameRules(draft.rules, state.defaults))
}

export function sanitizeProvidersDefault(state: SanitizeState): string[] {
  return state.defaultProviders.filter(id => state.options.some(option => option.id === id))
}

export function toggleSanitizeRole(rule: SanitizeRule, role: SanitizeRole, checked: boolean): SanitizeRule {
  const roles = checked
    ? SANITIZE_ROLES.filter(item => item === role || rule.roles.includes(item))
    : rule.roles.filter(item => item !== role)
  return { ...rule, roles: [...roles] }
}
