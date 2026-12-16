/**
 * 插件专属管理面板（pack admin / extras）的纯逻辑：类型、归一与输入校验。
 *
 * 对应桌面 `plugins-pack-admin-panels.tsx` 与 `plugins-pack-extras.tsx` 里
 * **服务器侧可做**的四块（S-89）：
 *   · ZCode / ZCode 国际版：验证码令牌池补货节奏（GET/PUT /api/zcode/captcha-pool）；
 *   · Cline 免费模型：Cline 伪装头逐键覆盖（GET/PUT /api/cline/headers）；
 *   · 后台维护任务：启停 / 执行时刻 / 立即执行 / 最近结果（GET/PATCH /api/plugins/tasks，
 *     POST /api/plugins/tasks/run）；
 *   · 运行环境 CLI（Antigravity `check_cli` / `install_cli`）：本质是上面任务表里
 *     的两条环境动作，按同一套接口立即执行。
 *
 * 本文件零 import，单测直接跑 TS。
 */

type Translate = (key: string, params?: Record<string, string | number>) => string

type RawObject = Record<string, unknown>

function isObject(value: unknown): value is RawObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return ''
}

function flag(value: unknown): boolean {
  if (value === true) return true
  if (typeof value === 'string') {
    const lowered = value.trim().toLowerCase()
    return lowered === 'true' || lowered === '1' || lowered === 'yes'
  }
  return false
}

function count(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  const parsed = Number(text(value))
  return Number.isFinite(parsed) ? parsed : 0
}

function stringMap(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {}
  if (!isObject(raw)) return out
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === 'string') out[key] = value
  }
  return out
}

/* ─── Cline 伪装头（/api/cline/headers）──────────────────────── */

export type ClineHeadersState = {
  overrides: Record<string, string>
  defaults: Record<string, string>
  effective: Record<string, string>
}

export type ClineHeaderRow = {
  key: string
  value: string
  isDefault: boolean
}

export function normalizeClineHeaders(raw: unknown): ClineHeadersState {
  const source = isObject(raw) ? raw : {}
  return {
    overrides: stringMap(source.overrides),
    defaults: stringMap(source.defaults),
    effective: stringMap(source.effective),
  }
}

/** 默认键在前（按默认值表顺序），新增自定义键在后 —— 与桌面 `clineRowsFrom` 同序。 */
export function clineRowsFrom(state: ClineHeadersState): ClineHeaderRow[] {
  const rows: ClineHeaderRow[] = Object.entries(state.defaults).map(([key, value]) => ({
    key,
    value: key in state.overrides ? state.overrides[key] : value,
    isDefault: true,
  }))
  for (const [key, value] of Object.entries(state.overrides)) {
    if (!(key in state.defaults)) rows.push({ key, value, isDefault: false })
  }
  return rows
}

/**
 * 编辑后的行 → 要提交的 overrides 整表：
 *   · 默认键：只有值**不同于默认值**时写入覆盖（改回默认 = 从覆盖表去掉）；
 *   · 自定义键：键与值都非空才提交；
 *   · 空键行忽略。
 */
export function buildClineOverrides(rows: ClineHeaderRow[], defaults: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const row of rows) {
    const key = row.key.trim()
    if (!key) continue
    if (row.isDefault) {
      if (row.value !== (defaults[key] ?? '')) out[key] = row.value
    } else if (row.value !== '') {
      out[key] = row.value
    }
  }
  return out
}

export function sameStringMap(a: Record<string, string>, b: Record<string, string>): boolean {
  const keysA = Object.keys(a)
  if (keysA.length !== Object.keys(b).length) return false
  return keysA.every(key => a[key] === b[key])
}

/* ─── 验证码令牌池节奏（/api/zcode/captcha-pool）──────────────── */

export type CaptchaPoolKey = 'zcodeCaptchaPoolTarget' | 'zcodeCaptchaPoolPollMs' | 'zcodeCaptchaPoolMaxPerRound'

export type CaptchaPoolSettings = Partial<Record<CaptchaPoolKey, number>>

export type CaptchaPoolField = {
  key: CaptchaPoolKey
  label: string
  unit: string
  min: number
  max: number
  hint: string
}

/** 字段顺序 / 边界 / 说明与桌面 `settings-model.ts::CAPTCHA_POOL_FIELDS` 逐项一致。 */
export const CAPTCHA_POOL_FIELDS: ReadonlyArray<CaptchaPoolField> = [
  {
    key: 'zcodeCaptchaPoolTarget',
    label: '库存目标',
    unit: '个',
    min: 1,
    max: 10,
    hint: '验证码库存的参考目标，默认 3 个，可填 1–10。只影响库存状态展示，不会因为低于目标自动生成令牌或弹出验证码。',
  },
  {
    key: 'zcodeCaptchaPoolPollMs',
    label: '轮询间隔',
    unit: '毫秒',
    min: 1000,
    max: 30000,
    hint: '有近期套餐池请求时读取库存状态的间隔，默认 2500 毫秒，可填 1000–30000。没有近期请求时降低读取频率，轮询不会发起验证码。',
  },
  {
    key: 'zcodeCaptchaPoolMaxPerRound',
    label: '单轮铸造上限',
    unit: '个',
    min: 1,
    max: 5,
    hint: '保留旧版配置兼容，当前不会自动连铸。每次点击「开始验证」只取得一枚令牌，失败或取消后停止。',
  },
]

export function normalizeCaptchaPool(raw: unknown): CaptchaPoolSettings {
  const source = isObject(raw) ? raw : {}
  const out: CaptchaPoolSettings = {}
  for (const field of CAPTCHA_POOL_FIELDS) {
    const value = source[field.key]
    if (typeof value === 'number' && Number.isFinite(value)) out[field.key] = value
  }
  return out
}

export type CaptchaPoolFieldError = {
  key: CaptchaPoolKey
  reason: 'empty' | 'not-integer' | 'range'
  min: number
  max: number
}

export function validateCaptchaPoolField(
  key: CaptchaPoolKey,
  raw: string | number,
): { ok: true; value: number } | { ok: false; error: CaptchaPoolFieldError } {
  const field = CAPTCHA_POOL_FIELDS.find(item => item.key === key)
  const min = field?.min ?? 0
  const max = field?.max ?? Number.MAX_SAFE_INTEGER
  const valueText = typeof raw === 'number' ? String(raw) : raw.trim()
  if (!valueText) return { ok: false, error: { key, reason: 'empty', min, max } }
  const value = Number(valueText)
  if (!Number.isInteger(value)) return { ok: false, error: { key, reason: 'not-integer', min, max } }
  if (value < min || value > max) return { ok: false, error: { key, reason: 'range', min, max } }
  return { ok: true, value }
}

/* ─── 后台维护任务（/api/plugins/tasks）────────────────────────── */

export type PluginTaskRun = {
  account: string
  name: string
  running: boolean
  lastRunAt: number
  nextRunAt: number
  error: string
  result: string
}

export type PluginTaskRow = {
  provider: string
  providerLabel: string
  category: string
  task: {
    id: string
    label: string
    enabled: boolean
    times: string[]
    intervalMs: number
    utcOffsetMinutes: number
  }
  runs: PluginTaskRun[]
  unavailable: string
  operation: {
    active: boolean
    at: number
    error: string
  } | null
}

function normalizeTaskRun(raw: unknown): PluginTaskRun | null {
  if (!isObject(raw)) return null
  const account = text(raw.account)
  if (!account) return null
  return {
    account,
    name: text(raw.name),
    running: flag(raw.running),
    lastRunAt: count(raw.lastRunAt),
    nextRunAt: count(raw.nextRunAt),
    error: text(raw.error),
    result: text(raw.result),
  }
}

function normalizeTaskRow(raw: unknown): PluginTaskRow | null {
  if (!isObject(raw)) return null
  const provider = text(raw.provider)
  const task = isObject(raw.task) ? raw.task : null
  const taskId = task ? text(task.id) : ''
  if (!provider || !task || !taskId) return null
  const times = Array.isArray(task.times) ? task.times.map(entry => text(entry)).filter(Boolean) : []
  const operationRaw = isObject(raw.operation) ? raw.operation : null
  return {
    provider,
    providerLabel: text(raw.providerLabel) || provider,
    category: text(raw.category),
    task: {
      id: taskId,
      label: text(task.label) || taskId,
      enabled: flag(task.enabled),
      times,
      intervalMs: count(task.interval_ms ?? task.intervalMs),
      utcOffsetMinutes: count(task.utc_offset_minutes ?? task.utcOffsetMinutes),
    },
    runs: (Array.isArray(raw.runs) ? raw.runs : [])
      .map(normalizeTaskRun)
      .filter((item): item is PluginTaskRun => item !== null),
    unavailable: text(raw.unavailable),
    operation: operationRaw
      ? {
          active: flag(operationRaw.active),
          at: count(operationRaw.at),
          error: text(operationRaw.error),
        }
      : null,
  }
}

export function normalizePluginTasks(raw: unknown): PluginTaskRow[] {
  const container = isObject(raw) ? raw : {}
  const list = Array.isArray(container.tasks) ? container.tasks : Array.isArray(raw) ? raw : []
  return list.map(normalizeTaskRow).filter((item): item is PluginTaskRow => item !== null)
}

/** 签到类任务归签到页，不在插件详情重复列（与桌面 `isCheckinTask` 同口径）。 */
export function isCheckinTask(row: Pick<PluginTaskRow, 'category'>): boolean {
  return row.category === 'checkin' || row.category === 'growth' || row.category === 'rewards'
}

export function pluginTaskRunning(row: Pick<PluginTaskRow, 'operation' | 'runs'>): boolean {
  return row.operation?.active === true || row.runs.some(run => run.running)
}

/** Antigravity 的 CLI 检测 / 下载是环境动作，不显示定时配置。 */
export function isEnvironmentActionTask(row: Pick<PluginTaskRow, 'provider' | 'task'>): boolean {
  return row.provider === 'antigravity' && (row.task.id === 'check_cli' || row.task.id === 'install_cli')
}

export function taskKey(row: Pick<PluginTaskRow, 'provider' | 'task'>): string {
  return `${row.provider}:${row.task.id}`
}

/** 与桌面 `plugins-pack-extras.tsx` 同一过滤：非签到 + 提供商属于该插件包。 */
export function packTaskRows(rows: PluginTaskRow[], providerIds: string[]): PluginTaskRow[] {
  if (providerIds.length === 0) return []
  const providers = new Set(providerIds)
  return rows.filter(row => !isCheckinTask(row) && providers.has(row.provider))
}

export function taskActionLabel(row: Pick<PluginTaskRow, 'task'>, running: boolean, t: Translate): string {
  if (running) return t('执行中…')
  if (row.task.id === 'check_cli') return t('检测状态')
  if (row.task.id === 'install_cli') return t('下载 / 更新')
  return t('立即执行')
}

export function latestTaskRunSummary(
  row: PluginTaskRow,
  running: boolean,
  t: Translate,
): { text: string; isError: boolean } {
  if (running) return { text: t('执行中…'), isError: false }
  if (row.unavailable) return { text: row.unavailable, isError: true }
  if (row.operation?.error) return { text: row.operation.error, isError: true }
  let latest: PluginTaskRun | null = null
  for (const run of row.runs) {
    if (!latest || (run.lastRunAt || 0) >= (latest.lastRunAt || 0)) latest = run
  }
  if (latest) {
    if (latest.running) return { text: t('执行中…'), isError: false }
    if (latest.error) return { text: latest.error, isError: true }
    if (latest.result) {
      const time = latest.lastRunAt > 0 ? ` · ${new Date(latest.lastRunAt).toLocaleString()}` : ''
      return { text: `${latest.result}${time}`, isError: false }
    }
  }
  return { text: t('尚未执行'), isError: false }
}

/** 执行时刻输入（逗号 / 空格 / 中文逗号分隔）→ 字符串数组。 */
export function parseTaskTimes(raw: string): string[] {
  return raw
    .split(/[,，\s]+/)
    .map(part => part.trim())
    .filter(Boolean)
}

/* ─── 哪些插件包显示哪些专属面板 ─────────────────────────────── */

export function showsZcodeCaptchaPool(providerIds: string[]): boolean {
  return providerIds.includes('zcode') || providerIds.includes('zcode-intl')
}

export function showsClineHeaders(providerIds: string[]): boolean {
  return providerIds.includes('cline-free') || providerIds.includes('cline')
}
