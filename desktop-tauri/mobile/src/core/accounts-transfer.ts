/**
 * 手机端「账号导出 / 导入」纯逻辑（G-17）。
 *
 * 口径对齐桌面壳与网页端：
 *   - 导出文件：GET /api/accounts/export → `{ version, exportedAt, customProviders, accounts }`
 *     落盘时存 `data` 本体（不包 `{success,data}` 信封），JSON 两空格缩进；
 *   - 逐账号 / 分组导出：POST /api/accounts/export-files → `{ total, files, failed }`，
 *     每个 file.content 是单账号导出文件（format: "agent2api-account"）；
 *   - 导入：桌面 `commands.rs::import_accounts` / 网页 `web_shim.rs::importAccountsViaFile`
 *     同口径合并多个 .json → POST /api/accounts/import（服务端固定 merge 语义：
 *     同提供商 + 同业务身份命中更新，未命中新增，桌面端实时登录态跳过）。
 *
 * 本文件不依赖 React / 网络，仅通过纯函数 `./i18n` 取文案，便于 `node --test` 直接跑。
 */

import { t } from './i18n'

export type JsonObject = Record<string, unknown>

export function isRecord(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function pickText(source: unknown, keys: readonly string[]): string | undefined {
  if (!isRecord(source)) return undefined
  for (const key of keys) {
    const value = source[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
    if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  }
  return undefined
}

/** 与服务端 `account_identity::text` 同口径：pluginSecret 里有时优先取它。 */
function fieldText(fields: JsonObject, keys: readonly string[]): string | undefined {
  const secret = fields.pluginSecret
  if (isRecord(secret) && keys.some(key => Object.prototype.hasOwnProperty.call(secret, key))) {
    return pickText(secret, keys)
  }
  return pickText(fields, keys)
}

function hasOwn(object: JsonObject, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(object, key)
}

export function stripBom(text: string): string {
  return text.startsWith('\uFEFF') ? text.slice(1) : text
}

/* ─── 错误 ─────────────────────────────────────────────── */

export type TransferErrorCode =
  | 'not-json'
  | 'missing-accounts'
  | 'invalid-document'
  | 'custom-providers-not-array'
  | 'no-accounts'
  | 'read-failed'
  | 'empty-file'

/**
 * 带错误码的本地错误：界面按 code 取本地化文案，message 也走 t() 本地化。
 * message 只作日志 / 测试的可读兜底。
 */
export class TransferError extends Error {
  code: TransferErrorCode
  detail?: string

  constructor(code: TransferErrorCode, message: string, detail?: string) {
    super(message)
    this.name = 'TransferError'
    this.code = code
    this.detail = detail
  }
}

/* ─── 导入文件解析 ─────────────────────────────────────── */

export type ImportDocument = {
  accounts: unknown[]
  customProviders?: unknown[]
}

export type ImportPayload = {
  accounts: unknown[]
  customProviders?: unknown[]
  /** 与桌面壳 commands.rs 同形；服务端当前固定按身份 merge，字段保留以便对齐。 */
  mode: 'merge'
}

export type ImportFileError = {
  id: string
  message: string
}

export type ImportTextFile = {
  name: string
  text: string
}

export type PreparedImportFile = {
  fileName: string
  accountCount: number
  customProviderCount: number
  error?: string
}

export type PreparedImport = {
  files: PreparedImportFile[]
  payload: ImportPayload | null
  fileErrors: ImportFileError[]
  accountCount: number
  customProviderCount: number
}

function unwrapEnvelope(parsed: unknown): unknown {
  if (!isRecord(parsed) || hasOwn(parsed, 'accounts')) return parsed
  const data = parsed.data
  if (isRecord(data) && hasOwn(data, 'accounts')) return data
  return parsed
}

/** 解析单份 JSON 文档：导出文件 / 旧网页信封 / 单账号文件 / 裸账号数组。 */
export function parseImportDocument(parsed: unknown): ImportDocument {
  const document = unwrapEnvelope(parsed)
  let accounts: unknown[]
  if (Array.isArray(document)) {
    accounts = document
  } else if (isRecord(document)) {
    if (hasOwn(document, 'accounts')) {
      const value = document.accounts
      if (!Array.isArray(value)) {
        throw new TransferError('missing-accounts', '文件中缺少 accounts 数组')
      }
      accounts = value
    } else if (pickText(document, ['id'])) {
      accounts = [document]
    } else {
      throw new TransferError('invalid-document', '文件内容既不是导出文件、单账号文件，也不是账号数组')
    }
  } else {
    throw new TransferError('invalid-document', '文件内容既不是导出文件、单账号文件，也不是账号数组')
  }

  let customProviders: unknown[] | undefined
  if (isRecord(document) && hasOwn(document, 'customProviders')) {
    const value = document.customProviders
    if (!Array.isArray(value)) {
      throw new TransferError('custom-providers-not-array', 'customProviders 必须是数组')
    }
    customProviders = value
  }
  return { accounts, customProviders }
}

function parseImportText(file: ImportTextFile): ImportDocument {
  let parsed: unknown
  try {
    parsed = JSON.parse(stripBom(file.text))
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new TransferError('not-json', t('文件不是有效 JSON：{reason}', { reason: detail }), detail)
  }
  return parseImportDocument(parsed)
}

/**
 * 多文件合并解析：与桌面壳 `commands.rs::parse_import_file_text` /
 * 网页端 `web_shim.rs::buildImportPayload` 同口径。
 *
 * 单文件解析失败直接抛错；多文件时坏文件进 fileErrors、好文件继续合并；
 * 全部文件都坏时返回 payload=null + fileErrors（由界面汇成「失败 N 个」）。
 */
export function prepareImportFiles(
  files: readonly ImportTextFile[],
  options: { multi?: boolean } = {},
): PreparedImport {
  if (!files.length) {
    throw new TransferError('no-accounts', '所选文件中没有可导入的账号')
  }
  const multi = options.multi ?? files.length > 1
  const allAccounts: unknown[] = []
  const providerOrder: string[] = []
  const providerMap = new Map<string, unknown>()
  const extraProviders: unknown[] = []
  const fileErrors: ImportFileError[] = []
  const summaries: PreparedImportFile[] = []

  for (const file of files) {
    const label = file.name || '未知文件'
    let part: ImportDocument
    try {
      part = parseImportText(file)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (!multi) throw error
      fileErrors.push({ id: label, message })
      summaries.push({
        fileName: label,
        accountCount: 0,
        customProviderCount: 0,
        error: message,
      })
      continue
    }

    allAccounts.push(...part.accounts)
    if (part.customProviders) {
      for (const definition of part.customProviders) {
        const defId = isRecord(definition) ? pickText(definition, ['id']) : undefined
        if (defId) {
          if (!providerMap.has(defId)) providerOrder.push(defId)
          providerMap.set(defId, definition)
        } else {
          extraProviders.push(definition)
        }
      }
    }
    summaries.push({
      fileName: label,
      accountCount: part.accounts.length,
      customProviderCount: part.customProviders?.length ?? 0,
    })
  }

  if (allAccounts.length === 0) {
    if (fileErrors.length === 0) {
      throw new TransferError('no-accounts', '所选文件中没有可导入的账号')
    }
    return {
      files: summaries,
      payload: null,
      fileErrors,
      accountCount: 0,
      customProviderCount: 0,
    }
  }

  const mergedProviders: unknown[] = [
    ...providerOrder.map(id => providerMap.get(id)),
    ...extraProviders,
  ]
  const payload: ImportPayload = { accounts: allAccounts, mode: 'merge' }
  if (mergedProviders.length) payload.customProviders = mergedProviders

  return {
    files: summaries,
    payload,
    fileErrors,
    accountCount: allAccounts.length,
    customProviderCount: mergedProviders.length,
  }
}

/* ─── 导出 ─────────────────────────────────────────────── */

export type AccountsExportData = {
  version?: number
  exportedAt?: number
  customProviders?: unknown[]
  accounts?: unknown[]
  scriptPluginIdentities?: Record<string, unknown>
  [key: string]: unknown
}

export type ExportFileSelection = { id: string } | { provider: string }

export type ExportFileItem = {
  id: string
  name: string
  fileName: string
  content: unknown
}

export type ExportFilesResponse = {
  total?: number
  files?: ExportFileItem[]
  failed?: Array<{ id?: string; name?: string; error?: string }>
}

/** 全部账号导出文件名：与网页端 `web_shim.rs::downloadFile` 一致。 */
export const ALL_ACCOUNTS_EXPORT_FILE = 'agent2api-accounts.json'

export function exportCounts(data: AccountsExportData | null | undefined): {
  accounts: number
  customProviders: number
} {
  return {
    accounts: Array.isArray(data?.accounts) ? data.accounts.length : 0,
    customProviders: Array.isArray(data?.customProviders) ? data.customProviders.length : 0,
  }
}

/** 落盘文本：JSON 两空格缩进，存 data 本体（与桌面 / 网页导出文件同格式）。 */
export function exportDocumentText(data: unknown): string {
  return JSON.stringify(data, null, 2)
}

export function normalizeExportFiles(response: ExportFilesResponse | null | undefined): {
  total: number
  files: ExportFileItem[]
  failed: Array<{ id?: string; name?: string; error?: string }>
} {
  const files = Array.isArray(response?.files)
    ? response.files.filter((item): item is ExportFileItem => isRecord(item) && typeof item.fileName === 'string')
    : []
  const failed = Array.isArray(response?.failed) ? response.failed : []
  const total = typeof response?.total === 'number' ? response.total : files.length + failed.length
  return { total, files, failed }
}

/* ─── 导入预览（与服务端身份合并口径同向的预测）─────────── */

export const RESERVED_DESKTOP_IDS: ReadonlySet<string> = new Set([
  'raccoon-desktop',
  'desktop-auth',
  'autoclaw-desktop',
  'autoclaw-intl-desktop',
  'cline-free-desktop',
  'cline-pass-desktop',
])

const USER_KEYS = ['userId', 'user_id', 'userid', 'uid'] as const
const ACCESS_KEYS = ['accessToken', 'access_token', 'token', 'session', 'oauth_access_token'] as const
const REFRESH_KEYS = ['refreshToken', 'refresh_token'] as const
const API_KEYS = ['apiKey', 'api_key', 'accessToken', 'access_token'] as const
const FALLBACK_KEYS = [
  'userId',
  'user_id',
  'userid',
  'uid',
  'loginName',
  'login_name',
  'account',
  'email',
  'phone',
  'username',
] as const

const CREDENTIAL_KEYS = [
  ...ACCESS_KEYS,
  ...REFRESH_KEYS,
  'apiKey',
  'api_key',
  'jwt',
  'modelAppKey',
  'appKey',
  'model_app_key',
  'secretAccessKey',
  'securityToken',
  'accessKeyId',
  'secretKey',
] as const

function hasDesktopFlag(fields: JsonObject): boolean {
  if (fields.desktop === true) return true
  if (isRecord(fields.pluginSecret) && fields.pluginSecret.desktop === true) return true
  if (isRecord(fields.pluginPublic) && fields.pluginPublic.desktop === true) return true
  return false
}

export function resolveImportProvider(fields: JsonObject): string {
  const raw = pickText(fields, ['provider']) ?? ''
  const provider = raw || 'workbuddy'
  if (provider === 'workbuddy' && (fields.pluginSecret === undefined || fields.pluginSecret === null)) {
    const edition = pickText(fields, ['edition'])
    return edition === 'intl' ? 'workbuddy-intl' : 'workbuddy'
  }
  return provider
}

function isDesktopReference(provider: string, fields: JsonObject): boolean {
  if (fields.pluginIdentityContract === 1) return hasDesktopFlag(fields)
  if (provider === 'kuku' || provider === 'orcaterm') return false
  return hasDesktopFlag(fields)
}

export function isSkippedImportAccount(item: unknown): boolean {
  if (!isRecord(item)) return false
  const provider = resolveImportProvider(item)
  const id = pickText(item, ['id'])
  if (id && (RESERVED_DESKTOP_IDS.has(id) || id.endsWith('-desktop') && (provider === 'cline-free' || provider === 'cline-pass'))) {
    return true
  }
  return isDesktopReference(provider, item)
}

function variantOf(fields: JsonObject): string {
  return fieldText(fields, ['variant']) ?? 'solo'
}

function officeBaseOf(fields: JsonObject): string {
  const base = (pickText(fields, ['baseUrl', 'base_url', 'api_base', 'apiBase']) ?? '').replace(/\/+$/, '')
  if (!base || base.endsWith('/v2')) return base
  return `${base}/v2`
}

function stableIdentity(provider: string, fields: JsonObject): string | undefined {
  if (fields.pluginIdentityContract === 1) return fieldText(fields, ['pluginIdentity'])
  switch (provider) {
    case 'workbuddy':
    case 'workbuddy-intl':
      return fieldText(fields, ['uid'])
    case 'catpaw':
      return fieldText(fields, ['uid', 'loginName', 'login_name'])
    case 'kuku':
      return fieldText(fields, ['uid'])
    case 'codearts': {
      const domain = fieldText(fields, ['domain_id', 'domainId'])
      const user = fieldText(fields, ['user_id', 'userId'])
      return domain && user ? `${domain}\u0000${user}` : undefined
    }
    case 'qoder':
    case 'qoder-intl': {
      const user = fieldText(fields, USER_KEYS)
      return user ? `${provider}:${user}` : undefined
    }
    case 'trae': {
      const uid = fieldText(fields, ['uid'])
      return uid ? `${variantOf(fields)}:${uid}` : undefined
    }
    case 'cline-free':
    case 'cline-pass':
      return (
        fieldText(fields, ['account', 'accountId', 'account_id', 'userId', 'user_id', 'uid']) ??
        fieldText(fields, ['pluginIdentity'])
      )
    case 'officeace': {
      const key = fieldText(fields, ['modelAppKey', 'appKey', 'model_app_key'])
      if (!key) return undefined
      const base = officeBaseOf(fields)
      return base ? `${base}\u0000${key}` : key
    }
    case 'antigravity':
      return fieldText(fields, ['email', 'userId', 'user_id'])?.toLowerCase()
    case 'raccoon':
    case 'autoclaw':
    case 'autoclaw-intl':
    case 'zcode':
    case 'zcode-intl':
    case 'monkeycode':
    case 'monkeycode-intl':
    case 'chatglm':
    case 'lobsterai':
      return fieldText(fields, USER_KEYS)
    case 'orcaterm':
      return fieldText(fields, ['uid', 'userId', 'user_id'])
    case 'loomy':
      return fieldText(fields, ['userId', 'userid', 'user_id', 'uid', 'phone'])
    case 'commandcode':
      return fieldText(fields, API_KEYS)
    case 'modelscope':
    case 'modelscope-intl':
      return fieldText(fields, ['userId', 'user_id', 'havanaId', 'HavanaId', 'uid'])
    case 'atomcode':
      return fieldText(fields, ['userId', 'user_id', 'uid', 'username', 'userName'])
    case 'accio':
    case 'accio-cn':
      return fieldText(fields, USER_KEYS)
    case 'claude-subscription':
    case 'chatgpt-subscription':
    case 'codex-subscription':
      return fieldText(fields, ['uid'])
    default:
      return fieldText(fields, FALLBACK_KEYS)
  }
}

/** 与服务端 `account_identity::same` 同向的近似判定（只用于导入前预览）。 */
function sameBusinessIdentity(provider: string, left: JsonObject, right: JsonObject): boolean {
  const leftStable = stableIdentity(provider, left)
  const rightStable = stableIdentity(provider, right)
  if (leftStable && rightStable && leftStable === rightStable) return true
  if (leftStable && rightStable && leftStable !== rightStable) return false
  for (const keys of [ACCESS_KEYS, REFRESH_KEYS, API_KEYS, ['jwt'] as const]) {
    const a = fieldText(left, keys)
    const b = fieldText(right, keys)
    if (a && b && a === b) return true
  }
  if (left.pluginSecret && right.pluginSecret && left.pluginSecret === right.pluginSecret) {
    return JSON.stringify(left.pluginSecret) === JSON.stringify(right.pluginSecret)
  }
  return false
}

export type ImportPreviewAction = 'update' | 'add' | 'skip'

export type ImportPreviewItem = {
  index: number
  id: string
  name: string
  provider: string
  action: ImportPreviewAction
  /** skip 的原因；其余为空。 */
  reasonCode?: 'desktop-session' | 'reserved-desktop-id'
}

export type ImportPreview = {
  items: ImportPreviewItem[]
  updateCount: number
  addCount: number
  skipCount: number
}

function previewName(fields: JsonObject): string {
  return (
    pickText(fields, ['name', 'displayName', 'nickname', 'email']) ??
    pickText(fields, ['id']) ??
    '—'
  )
}

/**
 * 导入前预览：逐条给出「预计更新 / 预计新增 / 预计跳过」。
 * 实际结果由服务端 `/api/accounts/import` 决定（预览只用于让用户确认写入范围）。
 */
export function previewImport(accounts: readonly unknown[], existingAccounts: readonly unknown[]): ImportPreview {
  const existing: JsonObject[] = existingAccounts.filter(isRecord)
  const items: ImportPreviewItem[] = []
  let updateCount = 0
  let addCount = 0
  let skipCount = 0

  accounts.forEach((raw, index) => {
    const fields: JsonObject = isRecord(raw) ? raw : {}
    const provider = resolveImportProvider(fields)
    const id = pickText(fields, ['id']) ?? ''
    const name = previewName(fields)
    if (isSkippedImportAccount(raw)) {
      skipCount++
      const reserved = id !== '' && (RESERVED_DESKTOP_IDS.has(id) || id.endsWith('-desktop'))
      items.push({
        index,
        id: id || '—',
        name,
        provider,
        action: 'skip',
        reasonCode: reserved ? 'reserved-desktop-id' : 'desktop-session',
      })
      return
    }
    const matched = existing.some(record => {
      if (isDesktopReference(resolveImportProvider(record), record)) return false
      if (resolveImportProvider(record) !== provider) return false
      if (sameBusinessIdentity(provider, fields, record)) return true
      const existingId = pickText(record, ['id'])
      if (!id || !existingId || existingId !== id) return false
      const a = stableIdentity(provider, fields)
      const b = stableIdentity(provider, record)
      if (a && b && a !== b) return false
      return true
    })
    if (matched) {
      updateCount++
      items.push({ index, id: id || '—', name, provider, action: 'update' })
    } else {
      addCount++
      items.push({ index, id: id || '—', name, provider, action: 'add' })
    }
  })

  return { items, updateCount, addCount, skipCount }
}

/* ─── 导入结果 ─────────────────────────────────────────── */

export type ImportErrorItem = {
  id?: string
  message?: string
  skipped?: boolean
  customProvider?: boolean
  [key: string]: unknown
}

export type ImportResponse = {
  total?: number
  added?: number
  updated?: number
  skipped?: number
  failed?: number
  errors?: ImportErrorItem[]
  importedIds?: string[]
  customProviders?: { added?: number; updated?: number }
  importNotice?: string
  warning?: string
  warnings?: unknown[]
  subscriptionChecks?: unknown[]
  [key: string]: unknown
}

/**
 * 坏文件计入失败数并排在 errors 前面（与桌面壳 commands.rs 同口径）。
 */
export function mergeImportFileErrors(result: ImportResponse, fileErrors: readonly ImportFileError[]): ImportResponse {
  if (!fileErrors.length) return result
  const existingErrors = Array.isArray(result.errors) ? result.errors : []
  return {
    ...result,
    failed: (Number(result.failed) || 0) + fileErrors.length,
    errors: [...fileErrors, ...existingErrors],
  }
}

export function importErrorsOf(result: ImportResponse | null | undefined): {
  failures: ImportErrorItem[]
  skipped: ImportErrorItem[]
  customProviderWarnings: ImportErrorItem[]
} {
  const errors = Array.isArray(result?.errors) ? result.errors : []
  const failures: ImportErrorItem[] = []
  const skipped: ImportErrorItem[] = []
  const customProviderWarnings: ImportErrorItem[] = []
  for (const item of errors) {
    if (!isRecord(item)) continue
    const entry = item as ImportErrorItem
    if (entry.customProvider) customProviderWarnings.push(entry)
    else if (entry.skipped) skipped.push(entry)
    else failures.push(entry)
  }
  return { failures, skipped, customProviderWarnings }
}

export function importSummaryCounts(result: ImportResponse | null | undefined): {
  total: number
  added: number
  updated: number
  skipped: number
  failed: number
  customAdded: number
  customUpdated: number
} {
  const custom = isRecord(result?.customProviders) ? result.customProviders : {}
  return {
    total: Number(result?.total) || 0,
    added: Number(result?.added) || 0,
    updated: Number(result?.updated) || 0,
    skipped: Number(result?.skipped) || 0,
    failed: Number(result?.failed) || 0,
    customAdded: Number(custom.added) || 0,
    customUpdated: Number(custom.updated) || 0,
  }
}

/* ─── cc-switch 导入 ───────────────────────────────────── */

export type CcSwitchProvider = {
  id: string | number
  appType?: string
  name?: string
  notes?: string
  baseUrl?: string
  apiKey?: string
  protocol?: string
  models?: unknown[]
  modelMappings?: Array<{ alias?: string; target?: string }>
  importable?: boolean
  reason?: string
}

export type CcSwitchScan = {
  available?: boolean
  reason?: string
  path?: string
  total?: number
  providers?: CcSwitchProvider[]
}

export function ccSwitchProviders(scan: CcSwitchScan | null | undefined): CcSwitchProvider[] {
  if (!Array.isArray(scan?.providers)) return []
  return scan.providers.filter((item): item is CcSwitchProvider => isRecord(item) && item.id !== undefined)
}

export function importableCcSwitchProviders(scan: CcSwitchScan | null | undefined): CcSwitchProvider[] {
  return ccSwitchProviders(scan).filter(item => item.importable === true)
}

export function defaultCcSwitchSelection(scan: CcSwitchScan | null | undefined): Set<string> {
  return new Set(importableCcSwitchProviders(scan).map(item => String(item.id)))
}

/** 与桌面 `add-provider-import.tsx::runImport` 同形的创建请求体。 */
export function ccSwitchCreatePayload(item: CcSwitchProvider): {
  name: string
  protocol: string
  baseUrl: string
  apiKey: string
} {
  return {
    name: String(item.name ?? ''),
    protocol: String(item.protocol || 'chat_completions'),
    baseUrl: String(item.baseUrl ?? ''),
    apiKey: String(item.apiKey ?? ''),
  }
}

/**
 * 与桌面 `saveModels` 同口径：把 cc-switch 配的模型与 `[1M]` 别名映射登记成
 * 新家的初始模型清单；没有模型时不发请求。
 */
export function ccSwitchModelsPayload(
  providerId: string,
  item: CcSwitchProvider,
): {
  providerId: string
  models: Array<{ id: string; enabled: boolean; reasoning: string }>
  mappings: Array<{ alias: string; target: string; enabled: boolean; reasoning: string }>
} | null {
  if (!providerId) return null
  const models = (Array.isArray(item.models) ? item.models : [])
    .map(entry => String(entry ?? '').trim())
    .filter(Boolean)
    .map(id => ({ id, enabled: true, reasoning: '' }))
  if (!models.length) return null
  const mappings = (Array.isArray(item.modelMappings) ? item.modelMappings : [])
    .map(pair => ({
      alias: String(pair?.alias ?? '').trim(),
      target: String(pair?.target ?? '').trim(),
    }))
    .filter(pair => pair.alias && pair.target && pair.alias.toLowerCase() !== pair.target.toLowerCase())
    .map(pair => ({ ...pair, enabled: true, reasoning: '' }))
  return { providerId, models, mappings }
}

export function ccSwitchProtocolLabel(protocol: string | undefined): string {
  switch (protocol) {
    case 'anthropic':
      return 'Anthropic'
    case 'gemini':
      return 'Gemini'
    case 'responses':
      return 'Responses'
    case 'images':
      return 'Images'
    case 'embeddings':
      return 'Embeddings'
    case 'rerank':
      return 'Rerank'
    case 'decisions':
      return 'Decisions'
    case 'systemone':
      return 'System One'
    default:
      return String(protocol || '')
  }
}
