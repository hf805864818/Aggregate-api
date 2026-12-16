import { t } from './i18n'

/**
 * 手机端「隐私脱敏」纯逻辑层。
 *
 * 与桌面 `ui-islands/src/islands/settings-privacy-model.ts` 同一套服务端契约
 * （`GET/PUT /api/privacy`、`POST /api/privacy/test`），不依赖 React / DOM，
 * 便于 `node --test` 直接覆盖解析、校验、补丁与草稿比较。
 */

export type PrivacyAction = 'mask' | 'warn' | 'block'
export type PrivacyProviderMode = 'exclude' | 'include'
export type CustomRuleMatchType = 'prefix' | 'regex'

export type PrivacyCustomRule = {
  id: string
  name: string
  kind: string
  enabled: boolean
  matchType: CustomRuleMatchType
  pattern: string
  action?: PrivacyAction
}

export type PrivacyCategoryOption = {
  id: string
  label: string
  defaultOn: boolean
}

export type PrivacyLimits = {
  maxWords: number
  maxWordChars: number
  maxAllowlist: number
  maxCustomRules: number
  maxNameChars: number
  maxKindChars: number
  minPrefixChars: number
  maxPrefixChars: number
  maxRegexChars: number
  maxTestTextBytes: number
}

export type PrivacyPatch = {
  enabled?: boolean
  reversible?: boolean
  ephemeralPlaceholders?: boolean
  action?: PrivacyAction
  secrets?: boolean
  personal?: boolean
  categories?: Record<string, boolean>
  kindActions?: Record<string, PrivacyAction>
  words?: string[]
  wordsIgnoreCase?: boolean
  wordsWholeWord?: boolean
  customRules?: PrivacyCustomRule[]
  allowlist?: string[]
  providerMode?: PrivacyProviderMode
  providers?: string[]
  revision?: string
}

export type PrivacyState = {
  status: 'loading' | 'ready' | 'unavailable'
  enabled: boolean
  reversible: boolean
  ephemeralPlaceholders: boolean
  action: PrivacyAction
  secrets: boolean
  personal: boolean
  categories: Record<string, boolean>
  kindActions: Record<string, PrivacyAction>
  words: string[]
  wordsIgnoreCase: boolean
  wordsWholeWord: boolean
  customRules: PrivacyCustomRule[]
  allowlist: string[]
  providerMode: PrivacyProviderMode
  providers: string[]
  providerOptions: { id: string; label: string }[]
  categoryOptions: PrivacyCategoryOption[]
  vaultEntries: number
  revision: string
  saved: boolean
  limits: PrivacyLimits
}

export type PrivacyPreviewMatch = {
  kind: string
  label: string
  count: number
  action: PrivacyAction
}

export type PrivacyPreviewResult = {
  maskedText: string
  restoredText: string
  blocked: boolean
  blockMessage: string | null
  matches: PrivacyPreviewMatch[]
}

/** 14 类 PII 的默认目录；label 为简体中文 i18n 键，渲染时再过 t()。 */
export const DEFAULT_PRIVACY_CATEGORIES: PrivacyCategoryOption[] = [
  { id: 'email', label: '邮箱地址', defaultOn: true },
  { id: 'phone_cn', label: '中国大陆手机号', defaultOn: true },
  { id: 'id_card_cn', label: '中国身份证号', defaultOn: true },
  { id: 'bank_card', label: '银行卡号', defaultOn: true },
  { id: 'ssn', label: '美国社保号 (SSN)', defaultOn: true },
  { id: 'passport', label: '护照号', defaultOn: true },
  { id: 'iban', label: '国际银行账号 (IBAN)', defaultOn: true },
  { id: 'birthday', label: '出生日期', defaultOn: true },
  { id: 'mac', label: 'MAC 地址', defaultOn: true },
  { id: 'serial', label: '设备序列号', defaultOn: true },
  { id: 'public_ip', label: '公网 IP 地址 (v4/v6)', defaultOn: false },
  { id: 'home_path', label: '本机主目录用户名', defaultOn: false },
  { id: 'userhost', label: '登录名与主机名', defaultOn: false },
  { id: 'bucket', label: '云存储桶名称', defaultOn: false },
]

/** 密钥/钱包/凭据类 kind（与 core/privacy 的 kind 名称一一对应）。 */
export const PRIVACY_SECRET_KINDS = [
  'API_KEY',
  'PRIVATE_KEY',
  'JWT',
  'PASSWORD',
  'SECRET',
  'WALLET_KEY',
  'SEED_PHRASE',
] as const

/** 14 类 PII 对应的服务端 kind。 */
export const PRIVACY_CATEGORY_KINDS = [
  'EMAIL',
  'PHONE_CN',
  'ID_CARD_CN',
  'BANK_CARD',
  'SSN',
  'PASSPORT',
  'IBAN',
  'BIRTHDAY',
  'MAC',
  'SERIAL',
  'PUBLIC_IP',
  'HOME_PATH',
  'USERHOST',
  'BUCKET',
] as const

export const INITIAL_PRIVACY: PrivacyState = {
  status: 'loading',
  enabled: false,
  reversible: true,
  ephemeralPlaceholders: false,
  action: 'mask',
  secrets: true,
  personal: false,
  categories: {
    email: true,
    phone_cn: true,
    id_card_cn: true,
    bank_card: true,
    ssn: true,
    passport: true,
    iban: true,
    birthday: true,
    mac: true,
    serial: true,
    public_ip: false,
    home_path: false,
    userhost: false,
    bucket: false,
  },
  kindActions: {},
  words: [],
  wordsIgnoreCase: false,
  wordsWholeWord: false,
  customRules: [],
  allowlist: [],
  providerMode: 'exclude',
  providers: [],
  providerOptions: [],
  categoryOptions: DEFAULT_PRIVACY_CATEGORIES,
  vaultEntries: 0,
  revision: '',
  saved: true,
  limits: {
    maxWords: 200,
    maxWordChars: 256,
    maxAllowlist: 200,
    maxCustomRules: 50,
    maxNameChars: 128,
    maxKindChars: 24,
    minPrefixChars: 3,
    maxPrefixChars: 64,
    maxRegexChars: 500,
    maxTestTextBytes: 32 * 1024,
  },
}

export const PRIVACY_KIND_LABELS: Record<string, string> = {
  API_KEY: 'API 密钥',
  PRIVATE_KEY: '私钥内容',
  JWT: 'JWT 令牌',
  PASSWORD: '密码凭证',
  SECRET: '机密凭据',
  WALLET_KEY: '钱包私钥',
  SEED_PHRASE: '钱包助记词',
  EMAIL: '邮箱地址',
  PHONE_CN: '中国大陆手机号',
  ID_CARD_CN: '中国身份证号',
  BANK_CARD: '银行卡号',
  SSN: '美国社保号',
  PASSPORT: '护照号',
  IBAN: '国际银行账号',
  BIRTHDAY: '出生日期',
  MAC: 'MAC 地址',
  SERIAL: '设备序列号',
  PUBLIC_IP: '公网 IP 地址',
  HOME_PATH: '主目录用户名',
  USERHOST: '登录名/主机名',
  BUCKET: '云存储桶',
  TERM: '自定义保密词',
  CUSTOM: '自定义规则',
}

export const PRIVACY_TIPS = {
  panel: '隐私脱敏会在请求离开本机前识别密钥、钱包私钥/助记词、个人隐私信息与自定义保密词。默认使用稳定占位符以保护提示词缓存；也可开启每次请求随机占位符并隐藏类型。原文仅驻留内存，绝不落盘或随云同步上传。',
  personal: '启用后对邮箱、手机号、身份证号、银行卡、国际证件、设备与网络信息做检测，可按子类分别开关，并内置误判过滤。',
  words: '填写项目代号、内部域名、真实姓名或日期（每行一条）。填写日期会自动识别同一天的多种常见中英文写法。',
  allowlist: '填写允许原样放行的内容（每行一条），即使命中上述检测规则也会跳过脱敏。',
} as const

export const PRIVACY_NOTES = {
  panel: '默认关闭，配置与词表不参与云同步。脱敏仅作用于文本，不处理图片内容（视觉 MCP 的提示词与回复照常脱敏）；开启后生图/改图接口会被拒绝以防漏脱敏，原生思考块与签名块保持原样。',
} as const

export const PRIVACY_ACTION_OPTIONS: ReadonlyArray<{ value: PrivacyAction; label: string }> = [
  { value: 'mask', label: '遮罩替换（请求前脱敏）' },
  { value: 'warn', label: '仅提醒（记录命中，原文放行）' },
  { value: 'block', label: '拦截请求（命中即拒绝转发）' },
]

export const PRIVACY_ACTION_SHORT_LABELS: Record<PrivacyAction, string> = {
  mask: '遮罩替换',
  warn: '仅提醒',
  block: '拦截请求',
}

export function privacyActionLabel(action: unknown): string {
  switch (String(action ?? '').trim()) {
    case 'warn':
      return t('仅提醒')
    case 'block':
      return t('已拦截')
    default:
      return t('已遮罩')
  }
}

export function privacyKindLabel(kind: unknown): string {
  const key = String(kind ?? '').trim()
  if (!key) return t('敏感内容')
  const raw = PRIVACY_KIND_LABELS[key]
  return raw ? t(raw) : key
}

export function isPrivacyAction(value: unknown): value is PrivacyAction {
  return value === 'mask' || value === 'warn' || value === 'block'
}

function readStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === 'string')
}

function readCustomRules(value: unknown): PrivacyCustomRule[] {
  if (!Array.isArray(value)) return []
  const out: PrivacyCustomRule[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const row = item as Record<string, unknown>
    if (typeof row.id !== 'string' || typeof row.name !== 'string' || typeof row.pattern !== 'string') continue
    const matchType: CustomRuleMatchType = row.matchType === 'regex' ? 'regex' : 'prefix'
    out.push({
      id: row.id,
      name: row.name,
      kind: typeof row.kind === 'string' && row.kind.trim() ? row.kind.trim() : 'CUSTOM',
      enabled: row.enabled !== false,
      matchType,
      pattern: row.pattern,
      action: isPrivacyAction(row.action) ? row.action : undefined,
    })
  }
  return out
}

export function privacyStateFrom(data: unknown, previous: PrivacyState): PrivacyState {
  if (!data || typeof data !== 'object') {
    return { ...previous, status: 'unavailable' }
  }
  const rec = data as Record<string, unknown>
  if (typeof rec.enabled !== 'boolean') {
    return { ...previous, status: 'unavailable' }
  }
  const categories: Record<string, boolean> = { ...INITIAL_PRIVACY.categories }
  if (rec.categories && typeof rec.categories === 'object') {
    for (const [key, value] of Object.entries(rec.categories as Record<string, unknown>)) {
      if (typeof value === 'boolean') categories[key] = value
    }
  }
  const kindActions: Record<string, PrivacyAction> = {}
  if (rec.kindActions && typeof rec.kindActions === 'object') {
    for (const [key, value] of Object.entries(rec.kindActions as Record<string, unknown>)) {
      if (isPrivacyAction(value)) kindActions[key] = value
    }
  }
  const providerOptions: PrivacyState['providerOptions'] = []
  if (Array.isArray(rec.providerOptions)) {
    for (const item of rec.providerOptions) {
      if (!item || typeof item !== 'object') continue
      const row = item as Record<string, unknown>
      if (typeof row.id === 'string') {
        providerOptions.push({ id: row.id, label: typeof row.label === 'string' ? row.label : row.id })
      }
    }
  }
  const categoryOptions: PrivacyCategoryOption[] = []
  if (Array.isArray(rec.categoryOptions)) {
    for (const item of rec.categoryOptions) {
      if (!item || typeof item !== 'object') continue
      const row = item as Record<string, unknown>
      if (typeof row.id === 'string') {
        const fallback = DEFAULT_PRIVACY_CATEGORIES.find(cat => cat.id === row.id)
        categoryOptions.push({
          id: row.id,
          label: fallback?.label ?? (typeof row.label === 'string' ? row.label : row.id),
          defaultOn: row.defaultOn === true,
        })
      }
    }
  }
  const rawLimits = rec.limits && typeof rec.limits === 'object' ? (rec.limits as Record<string, unknown>) : {}
  const num = (key: keyof PrivacyLimits): number => {
    const value = Number(rawLimits[key])
    return Number.isFinite(value) && value > 0 ? value : INITIAL_PRIVACY.limits[key]
  }
  return {
    status: 'ready',
    enabled: rec.enabled === true,
    reversible: rec.reversible !== false,
    ephemeralPlaceholders: rec.ephemeralPlaceholders === true,
    action: isPrivacyAction(rec.action) ? rec.action : 'mask',
    secrets: rec.secrets !== false,
    personal: rec.personal === true,
    categories,
    kindActions,
    words: readStringList(rec.words),
    wordsIgnoreCase: rec.wordsIgnoreCase === true,
    wordsWholeWord: rec.wordsWholeWord === true,
    customRules: readCustomRules(rec.customRules),
    allowlist: readStringList(rec.allowlist),
    providerMode: rec.providerMode === 'include' ? 'include' : 'exclude',
    providers: readStringList(rec.providers),
    providerOptions,
    categoryOptions: categoryOptions.length ? categoryOptions : DEFAULT_PRIVACY_CATEGORIES,
    vaultEntries: Number.isFinite(Number(rec.vaultEntries)) ? Number(rec.vaultEntries) : 0,
    revision: typeof rec.revision === 'string' ? rec.revision : '',
    saved: rec.saved !== false,
    limits: {
      maxWords: num('maxWords'),
      maxWordChars: num('maxWordChars'),
      maxAllowlist: num('maxAllowlist'),
      maxCustomRules: num('maxCustomRules'),
      maxNameChars: num('maxNameChars'),
      maxKindChars: num('maxKindChars'),
      minPrefixChars: num('minPrefixChars'),
      maxPrefixChars: num('maxPrefixChars'),
      maxRegexChars: num('maxRegexChars'),
      maxTestTextBytes: num('maxTestTextBytes'),
    },
  }
}

export function parsePrivacyPreview(data: unknown): PrivacyPreviewResult {
  if (!data || typeof data !== 'object') {
    throw new Error(t('隐私预览返回格式不正确'))
  }
  const rec = data as Record<string, unknown>
  const matches: PrivacyPreviewMatch[] = []
  if (Array.isArray(rec.matches)) {
    for (const item of rec.matches) {
      if (!item || typeof item !== 'object') continue
      const row = item as Record<string, unknown>
      if (typeof row.kind !== 'string') continue
      const count = Number(row.count)
      matches.push({
        kind: row.kind,
        label: typeof row.label === 'string' ? row.label : row.kind,
        count: Number.isFinite(count) && count > 0 ? count : 0,
        action: isPrivacyAction(row.action) ? row.action : 'mask',
      })
    }
  }
  return {
    maskedText: typeof rec.maskedText === 'string' ? rec.maskedText : '',
    restoredText: typeof rec.restoredText === 'string' ? rec.restoredText : '',
    blocked: rec.blocked === true,
    blockMessage: typeof rec.blockMessage === 'string' && rec.blockMessage ? rec.blockMessage : null,
    matches,
  }
}

/** 生成保存/测试用的完整补丁；测试走 config 时去掉 revision。 */
export function privacyPatchFrom(draft: PrivacyState, options?: { includeRevision?: boolean }): PrivacyPatch {
  const patch: PrivacyPatch = {
    enabled: draft.enabled,
    reversible: draft.reversible,
    ephemeralPlaceholders: draft.ephemeralPlaceholders,
    action: draft.action,
    secrets: draft.secrets,
    personal: draft.personal,
    categories: draft.categories,
    kindActions: draft.kindActions,
    words: draft.words,
    wordsIgnoreCase: draft.wordsIgnoreCase,
    wordsWholeWord: draft.wordsWholeWord,
    customRules: draft.customRules.map(rule => ({
      id: rule.id,
      name: rule.name,
      kind: rule.kind,
      enabled: rule.enabled,
      matchType: rule.matchType,
      pattern: rule.pattern,
      ...(rule.action ? { action: rule.action } : {}),
    })),
    allowlist: draft.allowlist,
    providerMode: draft.providerMode,
    providers: draft.providers,
  }
  if (options?.includeRevision && draft.revision) patch.revision = draft.revision
  return patch
}

export function privacyTestPatchFrom(draft: PrivacyState): PrivacyPatch {
  return privacyPatchFrom(draft)
}

export function sanitizeKindInput(raw: string, maxChars: number): string {
  const cleaned = raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
  if (!cleaned) return 'CUSTOM'
  const prefixed = /^[A-Z]/.test(cleaned) ? cleaned : `CUSTOM_${cleaned}`
  return prefixed.slice(0, maxChars).replace(/_+$/g, '') || 'CUSTOM'
}

export function validatePrivacyRule(rule: PrivacyCustomRule, limits: PrivacyLimits): string {
  if (!rule.name.trim()) return t('请输入规则名称')
  if (Array.from(rule.name.trim()).length > limits.maxNameChars) {
    return t('规则名称最多 {n} 个字符', { n: limits.maxNameChars })
  }
  const pattern = rule.pattern.trim()
  if (!pattern) return rule.matchType === 'prefix' ? t('请输入密钥前缀') : t('请输入正则表达式')
  if (rule.matchType === 'prefix') {
    const length = Array.from(pattern).length
    if (length < limits.minPrefixChars) {
      return t('前缀至少需要 {n} 个字符', { n: limits.minPrefixChars })
    }
    if (length > limits.maxPrefixChars) {
      return t('前缀最多 {n} 个字符', { n: limits.maxPrefixChars })
    }
  } else if (Array.from(pattern).length > limits.maxRegexChars) {
    return t('正则表达式最多 {n} 个字符', { n: limits.maxRegexChars })
  }
  return ''
}

export function privacyRuleForApply(rule: PrivacyCustomRule, limits: PrivacyLimits): PrivacyCustomRule {
  return {
    ...rule,
    name: rule.name.trim(),
    kind: sanitizeKindInput(rule.kind, limits.maxKindChars),
    pattern: rule.pattern.trim(),
    action: rule.action && isPrivacyAction(rule.action) ? rule.action : undefined,
  }
}

export function newPrivacyRule(): PrivacyCustomRule {
  return {
    id: `priv-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    name: '',
    kind: 'CUSTOM',
    enabled: true,
    matchType: 'prefix',
    pattern: '',
  }
}

export function splitTerms(raw: string): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const key = trimmed.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(trimmed)
  }
  return out
}

/** 与后端 normalize_term_list 同口径：先按条数/单条长度校验，再检查上限。 */
export function validatePrivacyTerms(
  words: string[],
  allowlist: string[],
  limits: PrivacyLimits,
): string {
  for (const word of words) {
    if (Array.from(word).length > limits.maxWordChars) {
      return t('保密词单条最多 {n} 个字符', { n: limits.maxWordChars })
    }
  }
  if (words.length > limits.maxWords) {
    return t('保密词最多 {n} 条', { n: limits.maxWords })
  }
  for (const item of allowlist) {
    if (Array.from(item).length > limits.maxWordChars) {
      return t('白名单单条最多 {n} 个字符', { n: limits.maxWordChars })
    }
  }
  if (allowlist.length > limits.maxAllowlist) {
    return t('白名单最多 {n} 条', { n: limits.maxAllowlist })
  }
  return ''
}

export function validatePrivacyDraft(draft: PrivacyState): string {
  if (draft.customRules.length > draft.limits.maxCustomRules) {
    return t('自定义识别规则最多 {n} 条', { n: draft.limits.maxCustomRules })
  }
  for (const rule of draft.customRules) {
    const message = validatePrivacyRule(rule, draft.limits)
    if (message) return `${rule.name.trim() || t('自定义规则')}：${message}`
  }
  const termsError = validatePrivacyTerms(draft.words, draft.allowlist, draft.limits)
  if (termsError) return termsError
  return ''
}

export function privacyTestTextError(text: string, limits: PrivacyLimits): string {
  if (!text.trim()) return t('请输入要测试的文本')
  if (utf8Bytes(text) > limits.maxTestTextBytes) {
    return t('测试文本最多 {n} 字节', { n: limits.maxTestTextBytes })
  }
  return ''
}

export function utf8Bytes(text: string): number {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(text).length
  return unescape(encodeURIComponent(text)).length
}

function sortedRecord(value: Record<string, unknown>): Array<[string, unknown]> {
  return Object.keys(value)
    .sort()
    .map(key => [key, value[key]])
}

export function samePrivacyDraft(a: PrivacyState, b: PrivacyState): boolean {
  return (
    a.enabled === b.enabled
    && a.reversible === b.reversible
    && a.ephemeralPlaceholders === b.ephemeralPlaceholders
    && a.action === b.action
    && a.secrets === b.secrets
    && a.personal === b.personal
    && a.wordsIgnoreCase === b.wordsIgnoreCase
    && a.wordsWholeWord === b.wordsWholeWord
    && a.providerMode === b.providerMode
    && JSON.stringify(sortedRecord(a.categories)) === JSON.stringify(sortedRecord(b.categories))
    && JSON.stringify(sortedRecord(a.kindActions)) === JSON.stringify(sortedRecord(b.kindActions))
    && JSON.stringify(a.words) === JSON.stringify(b.words)
    && JSON.stringify(a.customRules) === JSON.stringify(b.customRules)
    && JSON.stringify(a.allowlist) === JSON.stringify(b.allowlist)
    && JSON.stringify(a.providers) === JSON.stringify(b.providers)
  )
}

export function setKindAction(
  kindActions: Record<string, PrivacyAction>,
  kind: string,
  action: PrivacyAction | undefined,
): Record<string, PrivacyAction> {
  const next = { ...kindActions }
  if (action) next[kind] = action
  else delete next[kind]
  return next
}

export function toggleProvider(providers: string[], id: string, checked: boolean): string[] {
  if (checked) {
    if (providers.includes(id)) return providers
    return [...providers, id].sort()
  }
  return providers.filter(item => item !== id)
}
