/**
 * 网关细项设置的纯逻辑（S-01 ~ S-06）。
 *
 * 字段键名、取值范围与默认值逐字对齐桌面端 `ui-islands/src/islands/settings-model.ts`
 * 以及 Rust 侧 `server/config/types.rs` 的常量：
 *   - 排队等待：queueMaxWaits 0–10（默认 2）、queueWaitSeconds 0–120（默认 0）
 *   - 请求超时：四项 1–3600（默认 30 / 300 / 300 / 300）
 *   - 重试：retryCount 0–10（默认 3）、retryCrossProviderCount 0–100（默认 32）、
 *     retryIntervalSeconds 0–300（默认 5）
 *   - 图片压缩：maxEdge 256–8192（2048）、quality 40–95（80）、thresholdKb 0–10240（512）
 *   - 心跳保活：默认开启，15 秒，范围 1–300 秒
 *
 * 本模块不依赖 React / window，也不在模块顶层层层求值 i18n，node:test 可以直接导入。
 */

export type BoundedField = {
  key: string
  min: number
  max: number
  defaultValue: number
}

export type BoundedValues<F extends readonly BoundedField[]> = {
  [K in F[number]['key']]: number
}

export const QUEUE_FIELDS = [
  { key: 'queueMaxWaits', min: 0, max: 10, defaultValue: 2 },
  { key: 'queueWaitSeconds', min: 0, max: 120, defaultValue: 0 },
] as const satisfies readonly BoundedField[]

export const TIMEOUT_FIELDS = [
  { key: 'connectTimeoutSeconds', min: 1, max: 3600, defaultValue: 30 },
  { key: 'headersTimeoutSeconds', min: 1, max: 3600, defaultValue: 300 },
  { key: 'streamIdleTimeoutSeconds', min: 1, max: 3600, defaultValue: 300 },
  { key: 'bodyTimeoutSeconds', min: 1, max: 3600, defaultValue: 300 },
] as const satisfies readonly BoundedField[]

export const RETRY_FIELDS = [
  { key: 'retryCount', min: 0, max: 10, defaultValue: 3 },
  { key: 'retryCrossProviderCount', min: 0, max: 100, defaultValue: 32 },
  { key: 'retryIntervalSeconds', min: 0, max: 300, defaultValue: 5 },
] as const satisfies readonly BoundedField[]

export const IMAGE_COMPRESS_FIELDS = [
  { key: 'imageCompressMaxEdge', min: 256, max: 8192, defaultValue: 2048 },
  { key: 'imageCompressQuality', min: 40, max: 95, defaultValue: 80 },
  { key: 'imageCompressThresholdKb', min: 0, max: 10240, defaultValue: 512 },
] as const satisfies readonly BoundedField[]

export const KEEPALIVE_DEFAULTS = {
  enabled: true,
  seconds: 15,
  defaultSeconds: 15,
  minSeconds: 1,
  maxSeconds: 300,
} as const

export type ParseFailure = 'empty' | 'not_integer' | 'range'

export type ParseResult =
  | { ok: true; value: number }
  | { ok: false; reason: ParseFailure; text: string }

/**
 * 前端校验：与桌面端 `parseInteger` 同一口径（只认十进制非负整数文本，
 * 不接受 `1e2` / `0x10` / 小数 / 负号）。
 */
export function parseBoundedInteger(raw: unknown, min: number, max: number): ParseResult {
  const text = String(raw ?? '').trim()
  if (!text) return { ok: false, reason: 'empty', text }
  if (!/^\d+$/.test(text)) return { ok: false, reason: 'not_integer', text }
  const value = Number(text)
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    return { ok: false, reason: 'range', text }
  }
  return { ok: true, value }
}

export type NumericTranslator = (key: string, params?: Record<string, string | number>) => string

/** 把校验失败原因拼成与桌面端逐字一致的提示文案（沿用 settings 域已有译文）。 */
export function formatNumericError(
  translate: NumericTranslator,
  noun: string,
  field: { min: number; max: number },
  reason: ParseFailure,
  text: string,
): string {
  if (reason === 'empty') {
    return translate('{noun}不能为空（可填 {min}–{max}）', { noun, min: field.min, max: field.max })
  }
  if (reason === 'not_integer') return translate('{noun}必须是整数', { noun })
  return translate('{noun}必须在 {min}–{max} 之间（当前填的是 {text}）', {
    noun,
    min: field.min,
    max: field.max,
    text,
  })
}

function readBoundedValue(record: Record<string, unknown>, field: BoundedField): number | null {
  const raw = record[field.key]
  if (typeof raw !== 'number' || !Number.isInteger(raw)) return null
  if (raw < field.min || raw > field.max) return null
  return raw
}

function asRecord(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {}
}

/**
 * 响应 → 完整数值对象：缺项 / 非整数 / 超范围都回落该字段的服务端默认值。
 * 用于两处：表单初值回填（避免把服务端值静默改成旧硬编码 15/120），以及保存后
 * 用响应刷新界面。
 */
export function normalizeBoundedSettings<F extends readonly BoundedField[]>(
  raw: unknown,
  fields: F,
): BoundedValues<F> {
  const record = asRecord(raw)
  const out: Record<string, number> = {}
  for (const field of fields) {
    out[field.key] = readBoundedValue(record, field) ?? field.defaultValue
  }
  return out as BoundedValues<F>
}

export function normalizeQueueSettings(raw: unknown) {
  return normalizeBoundedSettings(raw, QUEUE_FIELDS)
}

export function normalizeTimeoutSettings(raw: unknown) {
  return normalizeBoundedSettings(raw, TIMEOUT_FIELDS)
}

export function normalizeRetrySettings(raw: unknown) {
  return normalizeBoundedSettings(raw, RETRY_FIELDS)
}

export function initialDrafts<F extends readonly BoundedField[]>(fields: F): Record<string, string> {
  const out: Record<string, string> = {}
  for (const field of fields) out[field.key] = String(field.defaultValue)
  return out
}

export function draftsFromValues(values: Record<string, number>, fields?: readonly BoundedField[]): Record<string, string> {
  const keys = fields ? fields.map(field => field.key) : Object.keys(values)
  const out: Record<string, string> = {}
  for (const key of keys) out[key] = String(values[key] ?? '')
  return out
}

export type DraftsValidation<F extends readonly BoundedField[]> =
  | { ok: true; values: BoundedValues<F> }
  | { ok: false; field: F[number]; reason: ParseFailure; text: string }

export function validateBoundedDrafts<F extends readonly BoundedField[]>(
  drafts: Record<string, string>,
  fields: F,
): DraftsValidation<F> {
  const out: Record<string, number> = {}
  for (const field of fields) {
    const parsed = parseBoundedInteger(drafts[field.key], field.min, field.max)
    if (!parsed.ok) {
      return { ok: false, field, reason: parsed.reason, text: parsed.text }
    }
    out[field.key] = parsed.value
  }
  return { ok: true, values: out as BoundedValues<F> }
}

/* ─── 心跳保活（/api/stream-keepalive） ───────────────────── */

export type StreamKeepaliveState = {
  enabled: boolean
  seconds: number
  saved?: boolean
  defaultSeconds: number
  minSeconds: number
  maxSeconds: number
}

function positiveInt(raw: unknown): number | null {
  return typeof raw === 'number' && Number.isInteger(raw) && raw > 0 ? raw : null
}

export function normalizeKeepaliveState(raw: unknown): StreamKeepaliveState | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const source = raw as Record<string, unknown>
  const minSeconds = positiveInt(source.minSeconds) ?? KEEPALIVE_DEFAULTS.minSeconds
  const candidateMax = positiveInt(source.maxSeconds) ?? KEEPALIVE_DEFAULTS.maxSeconds
  const maxSeconds = candidateMax >= minSeconds ? candidateMax : KEEPALIVE_DEFAULTS.maxSeconds
  const candidateDefault = positiveInt(source.defaultSeconds) ?? KEEPALIVE_DEFAULTS.defaultSeconds
  const defaultSeconds =
    candidateDefault >= minSeconds && candidateDefault <= maxSeconds
      ? candidateDefault
      : KEEPALIVE_DEFAULTS.seconds
  const rawSeconds = positiveInt(source.seconds)
  const seconds =
    rawSeconds !== null && rawSeconds >= minSeconds && rawSeconds <= maxSeconds
      ? rawSeconds
      : defaultSeconds
  const state: StreamKeepaliveState = {
    enabled: source.enabled !== false,
    seconds,
    defaultSeconds,
    minSeconds,
    maxSeconds,
  }
  if (typeof source.saved === 'boolean') state.saved = source.saved
  return state
}

/* ─── 图片压缩（/api/image-compress） ─────────────────────── */

export type ImageCompressSettings = {
  imageCompressEnabled: boolean
  imageCompressMaxEdge: number
  imageCompressQuality: number
  imageCompressThresholdKb: number
}

export function normalizeImageCompressSettings(raw: unknown): ImageCompressSettings | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const source = raw as Record<string, unknown>
  const hasKnownField =
    typeof source.imageCompressEnabled === 'boolean' ||
    IMAGE_COMPRESS_FIELDS.some(field => readBoundedValue(source, field) !== null)
  if (!hasKnownField) return null
  const numbers = normalizeBoundedSettings(source, IMAGE_COMPRESS_FIELDS)
  return {
    imageCompressEnabled: source.imageCompressEnabled === true,
    ...numbers,
  }
}

/* ─── models.dev 模型元数据（/api/models/metadata） ────────── */

export type ModelsMetadataState = {
  modelsDevEnabled: boolean
  source: string
  updatedAt: number
  count: number
}

export function normalizeModelsMetadata(raw: unknown): ModelsMetadataState | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const source = raw as Record<string, unknown>
  const updatedAtRaw = source.updatedAt
  const updatedAt =
    typeof updatedAtRaw === 'number' && Number.isFinite(updatedAtRaw) && updatedAtRaw > 0
      ? updatedAtRaw
      : 0
  const countRaw = source.count
  const count =
    typeof countRaw === 'number' && Number.isFinite(countRaw) && countRaw >= 0
      ? Math.floor(countRaw)
      : 0
  return {
    // 缺字段按「开」处理：这个开关默认开（与桌面端 modelsDevState 一致）
    modelsDevEnabled: source.modelsDevEnabled !== false,
    source: typeof source.source === 'string' ? source.source : '',
    updatedAt,
    count,
  }
}

export type ModelsMetadataRefreshResult = {
  status: string
  message: string
  count: number
  state: ModelsMetadataState | null
}

export function normalizeModelsMetadataRefresh(raw: unknown): ModelsMetadataRefreshResult {
  const root = asRecord(raw)
  const row = asRecord(root.result)
  const status = typeof row.status === 'string' ? row.status : ''
  const message = typeof row.message === 'string' ? row.message : ''
  const countRaw = row.count
  const count =
    typeof countRaw === 'number' && Number.isFinite(countRaw) && countRaw >= 0
      ? Math.floor(countRaw)
      : 0
  return { status, message, count, state: normalizeModelsMetadata(root.status) }
}

export type ModelsDevSourceKind = 'builtin' | 'cache' | 'network' | 'other'

export function modelsDevSourceKind(source: string): ModelsDevSourceKind {
  if (source === 'builtin' || source === 'cache' || source === 'network') return source
  return 'other'
}

/* ─── 网页工具调用模拟（/api/web-tool-emulation） ─────────── */

export type WebToolProvider = {
  id: string
  label: string
  models: unknown[]
}

export type WebToolEmulationSettings = {
  enabled: boolean
  providers: WebToolProvider[]
}

export function normalizeWebToolEmulation(raw: unknown): WebToolEmulationSettings | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const source = raw as Record<string, unknown>
  if (typeof source.enabled !== 'boolean' || !Array.isArray(source.providers)) return null
  const providers: WebToolProvider[] = []
  for (const item of source.providers) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const provider = item as Record<string, unknown>
    if (typeof provider.id !== 'string' || typeof provider.label !== 'string') continue
    providers.push({
      id: provider.id,
      label: provider.label,
      models: Array.isArray(provider.models) ? provider.models : [],
    })
  }
  return { enabled: source.enabled, providers }
}
