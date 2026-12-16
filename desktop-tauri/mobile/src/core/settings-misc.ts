/**
 * 手机端设置杂项纯逻辑（G-21 captcha / S-10 品牌 / S-11 账号列表偏好 /
 * S-13 管理员信息 / S-14 关于外链 / N-14 日志筛选导出清空 /
 * N-15 提供商能力适配表）。
 *
 * S-12 数据存储明细与 G-25 数据保留入口已由 main 的 G-22 数据管理面板
 * （`DataSettingsSheet.tsx` + `core/data-settings.ts`）实现，本模块不再重复。
 *
 * 本文件不 import React / 网络 / i18n，可在 `node --test` 下直接用 Node 类型擦除加载；
 * 网络调用在同目录 `settings-misc-api.ts`，界面在 `views/settings-misc-sheets.tsx`。
 */

import {
  documentText,
  PROVIDER_CAPABILITY_KEYS,
  type PluginProviderDocumentation,
  type ProviderCapabilityKey,
  type ProviderCapabilityStatus,
  type ProviderDocumentation,
} from '../../../ui-shared/provider-docs'
import { usageHeadlineAmountOf } from '../../../ui-shared/usage-readings'

/* ─── G-21 机器人校验（/api/captcha） ─────────────────────── */

export type CaptchaProvider = 'altcha' | 'turnstile'

export type CaptchaSettings = {
  captchaDesktop: boolean
  captchaWeb: boolean
  localPanel: boolean
  captchaProvider: CaptchaProvider
  turnstileSiteKey: string
  turnstileSecretSet: boolean
  turnstileHostnames: string[]
  error: string | null
}

export type CaptchaPatch = {
  captchaDesktop?: boolean
  captchaWeb?: boolean
  captchaProvider?: CaptchaProvider
  turnstileSiteKey?: string
  turnstileSecretKey?: string
  turnstileHostnames?: string[]
}

function recordOf(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
}

export function normalizeCaptchaSettings(raw: unknown): CaptchaSettings {
  const obj = recordOf(raw)
  const hostnames = Array.isArray(obj.turnstileHostnames)
    ? obj.turnstileHostnames
        .filter((item): item is string => typeof item === 'string')
        .map(item => item.trim())
        .filter(Boolean)
    : []
  const errorText = typeof obj.error === 'string' ? obj.error.trim() : ''
  return {
    captchaDesktop: obj.captchaDesktop === true,
    captchaWeb: obj.captchaWeb === true,
    localPanel: obj.localPanel === true,
    captchaProvider: obj.captchaProvider === 'turnstile' ? 'turnstile' : 'altcha',
    turnstileSiteKey: typeof obj.turnstileSiteKey === 'string' ? obj.turnstileSiteKey : '',
    turnstileSecretSet: obj.turnstileSecretSet === true,
    turnstileHostnames: hostnames,
    error: errorText || null,
  }
}

/** 域名输入框：每行 / 逗号分隔，去空、去重、小写，最多 32 项（与服务端上限一致）。 */
export function parseCaptchaHostnames(input: string): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const part of input.split(/[\n,，]/)) {
    const value = part.trim().toLowerCase()
    if (!value || seen.has(value)) continue
    seen.add(value)
    out.push(value)
    if (out.length >= 32) break
  }
  return out
}

export function isValidCaptchaHostname(hostname: string): boolean {
  const value = hostname.trim().toLowerCase()
  if (!value || value.length > 253) return false
  if (/[/:*?#@]/.test(value)) return false
  if (!/^[a-z0-9.-]+$/.test(value)) return false
  return value.split('.').every(part => {
    if (!part || part.length > 63) return false
    if (part.startsWith('-') || part.endsWith('-')) return false
    return /^[a-z0-9-]+$/.test(part)
  })
}

export function turnstileConfigured(
  settings: Pick<CaptchaSettings, 'turnstileSiteKey' | 'turnstileSecretSet' | 'turnstileHostnames'>,
): boolean {
  return (
    settings.turnstileSiteKey.trim().length > 0 &&
    settings.turnstileSecretSet &&
    settings.turnstileHostnames.length > 0
  )
}

export type TurnstileInputError =
  | 'site_key_required'
  | 'secret_required'
  | 'hostnames_required'
  | 'hostname_invalid'

export function validateTurnstileInput(input: {
  siteKey: string
  secretKey: string
  secretSet: boolean
  hostnames: string[]
}): TurnstileInputError | null {
  if (!input.siteKey.trim()) return 'site_key_required'
  if (input.hostnames.length === 0) return 'hostnames_required'
  if (!input.hostnames.every(isValidCaptchaHostname)) return 'hostname_invalid'
  if (!input.secretKey.trim() && !input.secretSet) return 'secret_required'
  return null
}

/** 组装 Turnstile 保存/启用补丁；密钥留空表示保持服务端已存值不变。 */
export function buildTurnstilePatch(input: {
  siteKey: string
  secretKey: string
  secretSet: boolean
  hostnames: string[]
}): CaptchaPatch {
  const patch: CaptchaPatch = {
    captchaProvider: 'turnstile',
    turnstileSiteKey: input.siteKey.trim(),
    turnstileHostnames: input.hostnames,
  }
  const secret = input.secretKey.trim()
  if (secret) patch.turnstileSecretKey = secret
  return patch
}

/* ─── S-10 品牌设置（/api/branding） ─────────────────────── */

export const DEFAULT_BRANDING_NAME = 'Agent2API'
export const MAX_BRANDING_NAME_CHARS = 64
export const MAX_BRANDING_LOGO_BYTES = 2 * 1024 * 1024
export const BRANDING_LOGO_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const

export type Branding = { displayName: string; logoUrl: string | null }
export type BrandingPatch = { displayName?: string | null; logo?: string | null }
export type BrandingNameError = 'too_long' | 'control_chars'
export type BrandingLogoError = 'type' | 'empty' | 'too_large'

export function brandingNameError(name: string): BrandingNameError | null {
  const value = name.trim()
  if (Array.from(value).length > MAX_BRANDING_NAME_CHARS) return 'too_long'
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0
    if (code < 0x20 || code === 0x7f || code === 0x2028 || code === 0x2029) return 'control_chars'
  }
  return null
}

export function brandingLogoFileError(file: { type?: string; size?: number }): BrandingLogoError | null {
  if (!BRANDING_LOGO_TYPES.includes(file.type as (typeof BRANDING_LOGO_TYPES)[number])) return 'type'
  if (!file.size || file.size <= 0) return 'empty'
  if (file.size > MAX_BRANDING_LOGO_BYTES) return 'too_large'
  return null
}

export function estimateDataUrlBytes(dataUrl: string): number {
  const comma = dataUrl.indexOf(',')
  if (comma < 0) return 0
  const encoded = dataUrl.slice(comma + 1).replace(/\s/g, '')
  const padding = encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0
  return Math.max(0, Math.floor((encoded.length * 3) / 4) - padding)
}

/** 组装 PUT /api/branding 的请求体；logo 为 undefined 表示不改，null 表示恢复默认。 */
export function buildBrandingPatch(name: string, logo: string | null | undefined): BrandingPatch {
  const patch: BrandingPatch = { displayName: name.trim() }
  if (logo !== undefined) patch.logo = logo
  return patch
}

/** 解析 /api/panel/branding 或 PUT /api/branding 的响应（logoUrl 保留服务端相对路径）。 */
export function parseBrandingResponse(raw: unknown): Branding {
  const obj = recordOf(raw)
  const name = typeof obj.displayName === 'string' ? obj.displayName.trim() : ''
  let logoUrl: string | null = null
  if (
    typeof obj.logoUrl === 'string' &&
    /^\/api\/panel\/branding\/logo\?v=[a-f0-9]{64}$/.test(obj.logoUrl)
  ) {
    logoUrl = obj.logoUrl
  }
  return {
    displayName: Array.from(name).length > MAX_BRANDING_NAME_CHARS || !name ? DEFAULT_BRANDING_NAME : name,
    logoUrl,
  }
}

/* ─── S-13 管理员账号（/api/panel/account） ──────────────── */

export type PanelAccount = {
  registered: boolean
  username: string
  loginEnabled: boolean
}

export function normalizePanelAccount(raw: unknown): PanelAccount {
  const obj = recordOf(raw)
  return {
    registered: obj.registered === true,
    username: typeof obj.username === 'string' ? obj.username.trim() : '',
    loginEnabled: obj.loginEnabled === true,
  }
}

/* ─── S-11 账号列表偏好（本地 localStorage） ─────────────── */

/** 与桌面 `accounts-store.ts` 共用同一对键名与取值约定（'1' / '0'），语义一致。 */
export const ACCOUNT_NAMES_HIDDEN_KEY = 'workbuddy-desktop-accounts-names-hidden'
export const ACCOUNT_GROUP_TOTAL_FILTERED_KEY = 'workbuddy-desktop-accounts-group-total-filtered'
export const ACCOUNT_PREFS_EVENT = 'wb-account-prefs-changed'

export type AccountListPrefs = { namesHidden: boolean; groupTotalFiltered: boolean }
export type PrefStorage = {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

function defaultStorage(): PrefStorage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null
  } catch {
    return null
  }
}

export function readAccountListPrefs(storage: PrefStorage | null = defaultStorage()): AccountListPrefs {
  const read = (key: string): boolean => {
    try {
      return storage?.getItem(key) === '1'
    } catch {
      return false
    }
  }
  return {
    namesHidden: read(ACCOUNT_NAMES_HIDDEN_KEY),
    groupTotalFiltered: read(ACCOUNT_GROUP_TOTAL_FILTERED_KEY),
  }
}

export function setAccountListPref(
  pref: 'namesHidden' | 'groupTotalFiltered',
  value: boolean,
  storage: PrefStorage | null = defaultStorage(),
): AccountListPrefs {
  const key = pref === 'namesHidden' ? ACCOUNT_NAMES_HIDDEN_KEY : ACCOUNT_GROUP_TOTAL_FILTERED_KEY
  try {
    storage?.setItem(key, value ? '1' : '0')
  } catch {
    /* 存储不可用只影响下次启动 */
  }
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    try {
      window.dispatchEvent(new Event(ACCOUNT_PREFS_EVENT))
    } catch {
      /* ignore */
    }
  }
  return readAccountListPrefs(storage)
}

/** 与桌面 `maskName` 同口径：星号长度夹在 4–12 之间。 */
export function maskAccountName(name: string): string {
  if (!name) return ''
  return '*'.repeat(Math.min(Math.max(Array.from(name).length, 4), 12))
}

export function displayAccountName(name: string, hidden: boolean): string {
  return hidden ? maskAccountName(name) : name
}

/** 合计口径：默认整组；偏好开启后只统计当前筛选 / 搜索后可见的行。 */
export function selectGroupTotalAccounts<T extends { id: string }>(
  visible: T[],
  allInGroup: T[],
  filtered: boolean,
): T[] {
  return filtered ? visible : allInGroup
}

export type UsageBalanceInput = {
  id?: string
  usage?: Record<string, unknown> | null
  error?: string | null
  stale?: boolean
}

export type GroupBalanceSummary = {
  total: number
  counted: number
  pending: number
  failed: number
  uncountable: number
  unlimited: number
  additive: boolean
  sum: number | null
  unit: string
}

/**
 * 分组头「可用合计」：只做绝对值相加（与桌面 `groupBalanceOf` 的 additive 分支同口径）。
 * 不同单位或只有比例读数的账号记为未计入，不混加。
 */
export function summarizeGroupBalance(
  members: Array<{ id: string }>,
  usageMap: Record<string, UsageBalanceInput | undefined>,
): GroupBalanceSummary {
  let counted = 0
  let pending = 0
  let failed = 0
  let uncountable = 0
  let unlimited = 0
  let sum = 0
  let hasSum = false
  let unit = ''
  for (const member of members) {
    const row = usageMap[member.id]
    if (!row) {
      pending++
      continue
    }
    if (row.error) {
      failed++
      continue
    }
    const entry = row.usage
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      uncountable++
      continue
    }
    if (entry.unlimited === true) {
      unlimited++
      continue
    }
    const headline = usageHeadlineAmountOf(entry)
    if (!headline) {
      uncountable++
      continue
    }
    if (headline.unlimited) {
      unlimited++
      continue
    }
    if (headline.value === null) {
      uncountable++
      continue
    }
    const rowUnit = String(headline.unit || '积分').trim() || '积分'
    if (unit && rowUnit !== unit) {
      uncountable++
      continue
    }
    unit = rowUnit
    counted++
    sum += headline.value
    hasSum = true
  }
  return {
    total: members.length,
    counted,
    pending,
    failed,
    uncountable,
    unlimited,
    additive: true,
    sum: hasSum ? Number(sum.toFixed(2)) : null,
    unit,
  }
}

/* ─── N-14 运行日志：筛选 / 统计 / 导出 / 清空 ───────────── */

export type LogLevelFilter = 'all' | 'info' | 'warn' | 'error'
export const LOG_LEVEL_FILTERS: ReadonlyArray<{ id: LogLevelFilter }> = [
  { id: 'all' },
  { id: 'info' },
  { id: 'warn' },
  { id: 'error' },
]

export function buildLogsQuery(params: {
  level?: LogLevelFilter
  keyword?: string
  limit?: number
  offset?: number
}): string {
  const query = new URLSearchParams()
  if (params.limit !== undefined) query.set('limit', String(params.limit))
  if (params.offset !== undefined && params.offset > 0) query.set('offset', String(params.offset))
  if (params.level && params.level !== 'all') query.set('level', params.level)
  const keyword = params.keyword?.trim()
  if (keyword) query.set('keyword', keyword)
  return query.toString()
}

export function logsFilterActive(level: LogLevelFilter, keyword: string): boolean {
  return (Boolean(level) && level !== 'all') || keyword.trim().length > 0
}

/**
 * DELETE /api/logs 的查询串：有生效筛选时只带筛选参数（只删命中项）；
 * 无筛选时必须显式带 all=1（服务端护栏，防止漏传参数清空全部）。
 */
export function buildLogsDeleteQuery(params: { level?: LogLevelFilter; keyword?: string }): string {
  const query = buildLogsQuery({ level: params.level, keyword: params.keyword })
  return query || 'all=1'
}

export function countJsonlEntries(text: string): number {
  let count = 0
  for (const line of text.split(/\r?\n/)) {
    if (line.trim()) count++
  }
  return count
}

export function logsExportFilename(now: Date | number = Date.now()): string {
  const date = now instanceof Date ? now : new Date(now)
  const pad = (value: number, width = 2): string => String(value).padStart(width, '0')
  return `agent2api-logs-${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}T${pad(date.getUTCHours())}-${pad(date.getUTCMinutes())}-${pad(date.getUTCSeconds())}-${pad(date.getUTCMilliseconds(), 3)}Z.jsonl`
}

/** 日志导出文件名净化：与备份文件名同口径，去掉路径分隔符 / 控制字符 / 保留字符。 */
export function sanitizeLogExportFilename(raw: string, fallback: string = logsExportFilename()): string {
  const base = String(raw || '').split(/[\\/]/).pop() || ''
  const cleaned = base
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '_')
    .trim()
    .replace(/^\.+/, '')
  if (!cleaned) return fallback
  return cleaned.length > 180 ? cleaned.slice(cleaned.length - 180) : cleaned
}

export type LogStatsCounts = { total: number; info: number; warn: number; error: number; debug: number }

export function normalizeLogStats(raw: unknown): LogStatsCounts {
  const obj = recordOf(raw)
  const byLevel = recordOf(obj.byLevel)
  const count = (value: unknown): number => {
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) return Math.floor(value)
    if (typeof value === 'string' && /^\d+$/.test(value.trim())) return Number(value.trim())
    return 0
  }
  return {
    total: count(obj.total),
    info: count(byLevel.info),
    warn: count(byLevel.warn),
    error: count(byLevel.error),
    debug: count(byLevel.debug),
  }
}

/* ─── N-15 提供商能力适配表（/api/plugins?scope=docs） ─────── */

export type ProviderDocsView = {
  packs: PluginProviderDocumentation[]
  revision: string
  unchanged: boolean
}

export function normalizeProviderDocs(raw: unknown): ProviderDocsView {
  const obj = recordOf(raw)
  return {
    packs: Array.isArray(obj.providerDocs)
      ? (obj.providerDocs as PluginProviderDocumentation[])
      : [],
    revision: typeof obj.revision === 'string' ? obj.revision : '',
    unchanged: obj.unchanged === true,
  }
}

export function providerCapabilitySymbol(status: ProviderCapabilityStatus | undefined): string {
  switch (status) {
    case 'supported':
      return '✓'
    case 'implemented_unverified':
      return '待实测'
    case 'unsupported':
      return '✗'
    case 'not_applicable':
      return '—'
    default:
      return '?'
  }
}

export function providerCapabilityTone(
  status: ProviderCapabilityStatus | undefined,
): 'success' | 'warning' | 'danger' | 'neutral' {
  switch (status) {
    case 'supported':
      return 'success'
    case 'implemented_unverified':
      return 'warning'
    case 'unsupported':
      return 'danger'
    default:
      return 'neutral'
  }
}

export function providerCapabilityColumnKeys(): readonly ProviderCapabilityKey[] {
  return PROVIDER_CAPABILITY_KEYS
}

export function providerPackTitle(pack: PluginProviderDocumentation): string {
  return pack.id === 'builtin-subscriptions' ? '本体订阅' : pack.name
}

export function providerPackDescription(pack: PluginProviderDocumentation, locale: string): string {
  return documentText(pack.description, locale)
}

export function providerLabelText(provider: ProviderDocumentation): string {
  return provider.label || provider.id
}

export function providerRowNotes(
  provider: ProviderDocumentation,
  locale: string,
  labels: Record<ProviderCapabilityKey, string>,
): string[] {
  const notes = provider.notes.map(note => documentText(note, locale)).filter(Boolean)
  for (const key of PROVIDER_CAPABILITY_KEYS) {
    const note = documentText(provider.capabilities?.[key]?.note, locale)
    if (note) notes.push(`${labels[key]}：${note}`)
  }
  return [...new Set(notes)]
}

/* ─── S-14 关于与帮助静态外链 ─────────────────────────────── */

export const OFFICIAL_WEBSITE_URL = 'https://agent2api.dev'
export const SOURCE_REPO_URL = 'https://github.com/aimod-cc/Agent2API'
export const COMMUNITY_TELEGRAM_URL = 'https://t.me/+9gM8YPvgRL02NGRl'
export const QQ_GROUP_NUMBERS = ['1127656296', '1130894674', '1108276647'] as const
export const FEEDBACK_URLS = {
  bug: 'https://github.com/aimod-cc/Agent2API/issues/new?template=bug_report.yml',
  feature: 'https://github.com/aimod-cc/Agent2API/issues/new?template=feature_request.yml',
  provider: 'https://github.com/aimod-cc/Agent2API/issues/new?template=provider_request.yml',
} as const
