import { t } from './i18n'
import type { StorageSummary } from './api-extras'

/**
 * 手机端「设置 → 数据」纯逻辑层（G-22 / S-12）。
 *
 * 与桌面端同口径，但**不 import ui-islands / ui-shared**：
 *   · 数据保留：字段 / 默认值 / 上下限 / 校验逐项对齐服务端 `config/types.rs`
 *     与桌面 `settings-retention-model.ts`（事件日志 30 天 / 10000 条，请求日志
 *     99999 天 / 1000000 条，按天聚合 99999 天，范围 1–99999 天、1–100000000 条）；
 *     上游调试报文保留期由服务端固定为 3 天（`logs_store::DEBUG_RETENTION_DAYS`），
 *     `/api/retention` 没有对应写字段，界面只读展示。
 *   · 整库备份：密码至少 12 个字符且不超过 1024 字节（导出），恢复密码不超过
 *     1024 字节且 .a2ab 必填（旧 .sql 可留空）；文件名来自 Content-Disposition。
 *   · 恢复进度：形状对齐 `GET /api/backup/progress`（`db::backup::RestoreProgress`）。
 *   · 云同步：表单 / 视图 / 远端摘要形状对齐桌面 `settings-cloud-sync-model.ts`
 *     与服务端 `core/cloud_sync`。
 *
 * 全部是纯函数（只在模块加载时调用 t()，不碰 DOM / Capacitor / 网络），
 * 因此 `node --test` 可直接跑。
 */

/* ─── 数据保留 ─────────────────────────────────────────────── */

export const RETENTION_MIN_DAYS = 1
export const RETENTION_MAX_DAYS = 99999
export const RETENTION_MIN_COUNT = 1
export const RETENTION_MAX_COUNT = 100_000_000
/** 服务端 `logs_store::DEBUG_RETENTION_DAYS`：上游调试报文固定保留 3 天 */
export const DEBUG_RETENTION_DAYS = 3

export const RETENTION_DEFAULTS = {
  logRetentionDays: 30,
  logRetentionCount: 10_000,
  requestLogRetentionDays: 99_999,
  requestLogRetentionCount: 1_000_000,
  dailyAggregateRetentionDays: 99_999,
  requestLogEnabled: true,
} as const

export type RetentionNumericKey =
  | 'logRetentionDays'
  | 'logRetentionCount'
  | 'requestLogRetentionDays'
  | 'requestLogRetentionCount'
  | 'dailyAggregateRetentionDays'

export type RetentionSettings = Record<RetentionNumericKey, number> & {
  requestLogEnabled: boolean
}

export type RetentionField = {
  key: RetentionNumericKey
  kind: 'days' | 'count'
  min: number
  max: number
  label: string
  unit: string
  hint: string
}

/** 五项数字字段：文案 / 范围 / 提示与桌面 `settings-retention-model.ts` 逐字一致 */
export const RETENTION_FIELDS: RetentionField[] = [
  {
    key: 'logRetentionDays',
    kind: 'days',
    min: RETENTION_MIN_DAYS,
    max: RETENTION_MAX_DAYS,
    label: t('事件日志保留天数'),
    unit: t('天'),
    hint: t('登录 / 账号切换 / 429 切换等系统事件，可填 1–99999 天。'),
  },
  {
    key: 'logRetentionCount',
    kind: 'count',
    min: RETENTION_MIN_COUNT,
    max: RETENTION_MAX_COUNT,
    label: t('日志保留数量上限'),
    unit: t('条'),
    hint: t('默认 10000 条，按日志级别分配保留容量，超出后清理最旧的记录；同时受保留天数限制。'),
  },
  {
    key: 'requestLogRetentionDays',
    kind: 'days',
    min: RETENTION_MIN_DAYS,
    max: RETENTION_MAX_DAYS,
    label: t('请求日志保留天数'),
    unit: t('天'),
    hint: t('「请求日志」页的逐条请求记录，默认 99999 天，可填 1–99999 天；同时受数量上限限制。'),
  },
  {
    key: 'requestLogRetentionCount',
    kind: 'count',
    min: RETENTION_MIN_COUNT,
    max: RETENTION_MAX_COUNT,
    label: t('请求日志保留数量上限'),
    unit: t('条'),
    hint: t('默认 1000000 条（100 万），超出后清理最旧的请求记录及其原始正文，不影响按天聚合报表；同时受保留天数限制。'),
  },
  {
    key: 'dailyAggregateRetentionDays',
    kind: 'days',
    min: RETENTION_MIN_DAYS,
    max: RETENTION_MAX_DAYS,
    label: t('按天聚合保留天数'),
    unit: t('天'),
    hint: t('报表页的热力图与按天趋势，默认 99999 天（近似全量保留），可填 1–99999 天。'),
  },
]

export type RetentionParseResult =
  | { ok: true; value: number }
  | { ok: false; message: string }

function retentionFieldOf(key: RetentionNumericKey): RetentionField {
  return RETENTION_FIELDS.find(field => field.key === key) as RetentionField
}

/**
 * 校验单个保留项输入。与桌面 `parseInteger` 逐字同口径：
 * 只接受纯数字（`/^\d+$/`，`1e2` / `0x10` / 负数 / 小数都算非法），
 * 再校验上下限。
 */
export function parseRetentionInput(field: RetentionField, raw: unknown): RetentionParseResult {
  const text = String(raw ?? '').trim()
  const noun = field.kind === 'count' ? t('条数') : t('天数')
  if (!text) {
    return {
      ok: false,
      message: t('{noun}不能为空（可填 {min}–{max}）', { noun, min: field.min, max: field.max }),
    }
  }
  if (!/^\d+$/.test(text)) {
    return { ok: false, message: t('{noun}必须是整数', { noun }) }
  }
  const value = Number(text)
  if (!Number.isSafeInteger(value) || value < field.min || value > field.max) {
    return {
      ok: false,
      message: t('{noun}必须在 {min}–{max} 之间（当前填的是 {text}）', {
        noun,
        min: field.min,
        max: field.max,
        text,
      }),
    }
  }
  return { ok: true, value }
}

function retentionNumber(raw: unknown, key: RetentionNumericKey): number | null {
  let value: unknown = raw
  if (typeof raw === 'object' && raw !== null) {
    value = (raw as Record<string, unknown>)[key]
  }
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value)) return null
  const field = retentionFieldOf(key)
  if (value < field.min || value > field.max) return null
  return value
}

/**
 * 归一 `/api/retention`（GET/PUT 同形）的响应。任一项缺失或越界 → null，
 * 调用方按「读不到」处理（不把半份响应伪装成完整设置）。
 */
export function normalizeRetention(raw: unknown): RetentionSettings | null {
  if (typeof raw !== 'object' || raw === null) return null
  const record = raw as Record<string, unknown>
  const out = {} as Record<RetentionNumericKey, number>
  for (const field of RETENTION_FIELDS) {
    const value = retentionNumber(record[field.key], field.key)
    if (value === null) return null
    out[field.key] = value
  }
  if (typeof record.requestLogEnabled !== 'boolean') return null
  return { ...out, requestLogEnabled: record.requestLogEnabled }
}

/** 改小（或读不到旧值）会触发服务端立即清理历史数据，必须二次确认 */
export function isRetentionShrink(previous: number | null, next: number): boolean {
  return previous === null || next < previous
}

export function retentionShrinkHead(
  field: RetentionField,
  previous: number | null,
  value: number,
): string {
  if (field.kind === 'count') {
    return previous === null
      ? t('没能读到「{label}」的当前值，改为 {count} 条可能会删除超出的历史数据。', {
          label: field.label,
          count: value,
        })
      : t('「{label}」将从 {previous} 条改为 {count} 条。', {
          label: field.label,
          previous,
          count: value,
        })
  }
  return previous === null
    ? t('没能读到「{label}」的当前值，改为 {days} 天可能会删除超出的历史数据。', {
        label: field.label,
        days: value,
      })
    : t('「{label}」将从 {previous} 天改为 {days} 天。', {
        label: field.label,
        previous,
        days: value,
      })
}

export function retentionSavedMessage(
  field: RetentionField,
  value: number,
  shrinking: boolean,
): string {
  if (field.kind === 'count') {
    return shrinking
      ? t('✅ 数量上限已设为 {count} 条，超出部分已清理', { count: value })
      : t('✅ 数量上限已设为 {count} 条', { count: value })
  }
  return shrinking
    ? t('✅ 已保留 {days} 天，超出部分已清理', { days: value })
    : t('✅ 已保留 {days} 天', { days: value })
}

/* ─── 整库备份 / 恢复 ──────────────────────────────────────── */

export const BACKUP_EXTENSION = 'a2ab'
export const SQL_EXTENSION = 'sql'
export const BACKUP_MIN_PASSWORD_CHARS = 12
export const BACKUP_MAX_PASSWORD_BYTES = 1024
/** 服务端 `db::backup::MAX_BACKUP_BYTES` = 2 GiB */
export const MAX_BACKUP_BYTES = 2 * 1024 * 1024 * 1024

export type DatabaseTableStat = { table?: string; rows?: number }

export type BackupFileKind = 'a2ab' | 'sql'

export function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length
}

/** 导出密码校验：至少 12 个字符（按码点），且 UTF-8 不超过 1024 字节 */
export function validateExportPassword(password: string): string {
  if (utf8ByteLength(password) > BACKUP_MAX_PASSWORD_BYTES) return t('备份密码不能超过 1024 字节')
  if (Array.from(password).length < BACKUP_MIN_PASSWORD_CHARS) {
    return t('备份密码至少需要 12 位，建议使用较长且不重复的密码')
  }
  return ''
}

export function backupFileKind(fileName: string): BackupFileKind | null {
  const lower = String(fileName || '').trim().toLowerCase()
  if (lower.endsWith(`.${BACKUP_EXTENSION}`)) return 'a2ab'
  if (lower.endsWith(`.${SQL_EXTENSION}`)) return 'sql'
  return null
}

export function validateRestoreFile(file: { name: string; size: number }): string {
  if (backupFileKind(file.name) === null) return t('请选择 .a2ab 加密备份或旧 .sql 备份')
  if (!Number.isFinite(file.size) || file.size <= 0) return t('备份文件为空')
  if (file.size > MAX_BACKUP_BYTES) return t('备份文件超过 2GB 上限，请改用精简导出（不含日志）后重试')
  return ''
}

/** 恢复密码校验：.a2ab 必填且非空；旧 .sql 可留空；任何情况不超过 1024 字节 */
export function validateRestorePassword(password: string, fileName: string): string {
  const kind = backupFileKind(fileName)
  if (kind === null) return t('请选择 .a2ab 加密备份或旧 .sql 备份')
  if (utf8ByteLength(password) > BACKUP_MAX_PASSWORD_BYTES) return t('备份密码不能超过 1024 字节')
  if (kind === 'a2ab' && password.length === 0) {
    return t('请输入备份密码；旧 SQL 备份可以留空')
  }
  return ''
}

/** 与服务端 `backup_api::file_stamp` 同形：本地时间 YYYYMMDD-HHMMSS */
export function defaultBackupFilename(now: Date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  return (
    `agent2api-backup-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}` +
    `-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}.${BACKUP_EXTENSION}`
  )
}

/** 从 Content-Disposition 取 filename（取不到给空串，由调用方兜底） */
export function fileNameFromDisposition(value: string | null | undefined): string {
  if (!value) return ''
  const match = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(value)
  if (!match) return ''
  try {
    return decodeURIComponent(match[1])
  } catch {
    return match[1]
  }
}

/** 本地保存用文件名：去掉路径分隔符 / 控制字符 / 保留字符，空则回落默认名 */
export function sanitizeBackupFilename(raw: string, fallback: string = defaultBackupFilename()): string {
  const base = String(raw || '').split(/[\\/]/).pop() || ''
  const cleaned = base
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '_')
    .trim()
    .replace(/^\.+/, '')
  if (!cleaned) return fallback
  return cleaned.length > 180 ? cleaned.slice(cleaned.length - 180) : cleaned
}

export function backupFilenameFromResponse(
  disposition: string | null | undefined,
  now: Date = new Date(),
): string {
  return sanitizeBackupFilename(fileNameFromDisposition(disposition), defaultBackupFilename(now))
}

export function parseBackupTablesHeader(raw: string | null | undefined): DatabaseTableStat[] {
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const out: DatabaseTableStat[] = []
    for (const item of parsed) {
      if (typeof item !== 'object' || item === null) continue
      const record = item as Record<string, unknown>
      if (typeof record.table !== 'string') continue
      const rows = Number(record.rows)
      out.push({ table: record.table, rows: Number.isFinite(rows) && rows >= 0 ? rows : 0 })
    }
    return out
  } catch {
    return []
  }
}

export function parseBackupKeysHeader(raw: string | null | undefined): string[] {
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((item): item is string => typeof item === 'string')
  } catch {
    return []
  }
}

/** GET /api/backup/progress 的归一快照 */
export type RestoreProgress = {
  active: boolean
  done: boolean
  failed: boolean
  phase: string
  percent: number
  error: string
  result: unknown
  startedAt: number
  finishedAt: number
}

export function normalizeRestoreProgress(raw: unknown): RestoreProgress {
  const record = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {}
  const rawPercent = Number(record.percent)
  const percent = Number.isFinite(rawPercent) ? Math.max(0, Math.min(100, Math.round(rawPercent))) : 0
  const time = (value: unknown): number => {
    const n = Number(value)
    return Number.isFinite(n) && n > 0 ? Math.round(n) : 0
  }
  return {
    active: record.active === true,
    done: record.done === true,
    failed: record.failed === true,
    phase: typeof record.phase === 'string' ? record.phase.trim() : '',
    percent,
    error: typeof record.error === 'string' ? record.error : '',
    result: record.result ?? null,
    startedAt: time(record.startedAt),
    finishedAt: time(record.finishedAt),
  }
}

/** 进度只增不减（前后端同一口径：后端给阶段起点，前端取 max） */
export function mergeRestorePercent(previousPercent: number, nextPercent: number): number {
  const prev = Number.isFinite(previousPercent) ? previousPercent : 0
  const next = Number.isFinite(nextPercent) ? nextPercent : 0
  return Math.max(0, Math.min(100, Math.max(prev, next)))
}

export type RestoreResult = {
  tables: DatabaseTableStat[]
  tableCount: number
  safetyBackup: string
  warning: string
  reencryptedSecrets: number
  localKeysPreserved: boolean
  restoredKeys: string[]
  encrypted: boolean
}

/** 恢复结果（`/api/backup/upload` 响应 / 进度快照里的 result）归一 */
export function normalizeRestoreResult(raw: unknown): RestoreResult {
  const record = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {}
  const tables: DatabaseTableStat[] = []
  if (Array.isArray(record.tables)) {
    for (const item of record.tables) {
      if (typeof item !== 'object' || item === null) continue
      const row = item as Record<string, unknown>
      if (typeof row.table !== 'string') continue
      const rows = Number(row.rows)
      tables.push({ table: row.table, rows: Number.isFinite(rows) && rows >= 0 ? rows : 0 })
    }
  }
  return {
    tables,
    tableCount: tables.length,
    safetyBackup: typeof record.safetyBackup === 'string' ? record.safetyBackup : '',
    warning: typeof record.warning === 'string' ? record.warning.trim() : '',
    reencryptedSecrets: Number.isFinite(Number(record.reencryptedSecrets))
      ? Math.max(0, Math.round(Number(record.reencryptedSecrets)))
      : 0,
    localKeysPreserved: record.localKeysPreserved === true,
    restoredKeys: Array.isArray(record.restoredKeys)
      ? record.restoredKeys.filter((item): item is string => typeof item === 'string')
      : [],
    encrypted: record.encrypted === true,
  }
}

/* ─── 数据存储（S-12） ─────────────────────────────────────── */

export type StorageCountKey =
  | 'accounts'
  | 'logs'
  | 'requests'
  | 'dailyDays'
  | 'upstreamRaw'
  | 'downstreamRaw'

export type StorageSummaryView = {
  available: boolean
  path: string
  bytes: number | null
  counts: Record<StorageCountKey, number | null>
}

const STORAGE_COUNT_KEYS: StorageCountKey[] = [
  'accounts',
  'logs',
  'requests',
  'dailyDays',
  'upstreamRaw',
  'downstreamRaw',
]

/**
 * 归一 GET /api/storage（S-12）：库不可用时计数一律为 null（界面显「—」），
 * 路径仍照显（服务端在库未打开时用约定路径兜底）。
 */
export function storageSummaryView(summary: StorageSummary | null | undefined): StorageSummaryView {
  const db = summary?.database
  const available = Boolean(db && db.available === true)
  const file = typeof db?.file === 'string' ? db.file.trim() : ''
  const configDir = typeof summary?.configDir === 'string' ? summary.configDir.trim() : ''
  const path = file || configDir || '—'
  const read = (value: unknown): number | null => {
    if (!available) return null
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value) : null
  }
  const raw = db as Record<string, unknown> | undefined
  const counts = {} as Record<StorageCountKey, number | null>
  for (const key of STORAGE_COUNT_KEYS) {
    if (key === 'upstreamRaw') {
      // 兼容字段 debug 与 upstreamRaw 同值；新服务端两者都给
      counts[key] = read(raw?.upstreamRaw ?? raw?.debug)
    } else {
      counts[key] = read(raw?.[key])
    }
  }
  return {
    available,
    path,
    bytes: read(db?.bytes),
    counts,
  }
}

export function storageCountAvailable(view: StorageSummaryView): boolean {
  return view.available
}

/* ─── 云同步 ───────────────────────────────────────────────── */

export type CloudSyncStatus = {
  lastSyncAt?: number
  lastAction?: string
  lastSnapshotId?: string
  lastLocalHash?: string
  lastTargetId?: string
  lastUploadAt?: number
  lastAttemptAt?: number
  lastKeyFingerprint?: string
  lastError?: string
  lastErrorSource?: string
  retryAt?: number
  consecutiveFailures?: number
}

export type CloudSyncView = {
  provider: string
  webdav: { baseUrl: string; username: string; hasPassword: boolean; userAgent: string }
  s3: {
    region: string
    bucket: string
    accessKeyId: string
    endpoint: string
    urlStyle?: string
    hasSecretKey: boolean
    userAgent: string
  }
  hasSyncPassword: boolean
  enabled: boolean
  autoSync: boolean
  autoSyncIntervalMinutes: number
  remoteRoot: string
  profile: string
  status: CloudSyncStatus
  remotePath: string
  keyFingerprint: string | null
}

export type CloudSyncRemote = {
  empty?: boolean
  remotePath?: string
  manifestBytes?: number
  format?: string
  version?: number
  appVersion?: string
  schemaVersion?: number
  deviceName?: string
  createdAt?: string
  snapshotId?: string
  artifacts?: string[]
  compatible?: boolean
  incompatibleReason?: string
  keyFingerprint?: string | null
  localKeyFingerprint?: string | null
  keyRequired?: boolean
  hasKeyArtifact?: boolean
}

export type CloudSyncForm = {
  provider: string
  webdavBaseUrl: string
  webdavUsername: string
  webdavPassword: string
  webdavUserAgent: string
  s3Region: string
  s3Bucket: string
  s3AccessKeyId: string
  s3SecretAccessKey: string
  s3Endpoint: string
  s3UrlStyle: string
  s3UserAgent: string
  syncPassword: string
  enabled: boolean
  autoSync: boolean
  autoSyncIntervalMinutes: number
  remoteRoot: string
  profile: string
}

export const PROVIDER_WEBDAV = 'webdav'
export const PROVIDER_S3 = 's3'
export const S3_URL_STYLE_AUTO = 'auto'
export const S3_URL_STYLE_VIRTUAL_HOST = 'virtual_host'
export const S3_URL_STYLE_PATH = 'path'
export const MAX_AUTO_SYNC_INTERVAL_MINUTES = 4320

export const S3_URL_STYLE_OPTIONS = [
  { id: S3_URL_STYLE_AUTO, label: t('自动识别（推荐）') },
  { id: S3_URL_STYLE_VIRTUAL_HOST, label: t('虚拟主机风格（bucket.endpoint）') },
  { id: S3_URL_STYLE_PATH, label: t('路径风格（endpoint/bucket）') },
] as const

export const WEBDAV_PRESETS = [
  {
    id: 'jianguoyun',
    label: t('坚果云'),
    baseUrl: 'https://dav.jianguoyun.com/dav/',
    hint: t('坚果云需使用「第三方应用密码」（账户信息 → 安全选项里生成），地址必须是 /dav/ 下的目录。'),
  },
  {
    id: 'nextcloud',
    label: t('Nextcloud'),
    baseUrl: 'https://your-server/remote.php/dav/files/USERNAME/',
    hint: t('把地址里的 your-server 与 USERNAME 换成你自己的；目录不存在时会自动创建。'),
  },
  {
    id: 'synology',
    label: t('群晖 NAS'),
    baseUrl: 'http://your-nas-ip:5005/',
    hint: t('群晖需在「控制面板 → 应用程序门户 → WebDAV」里启用服务，端口默认 5005（HTTP）/ 5006（HTTPS）。'),
  },
  { id: 'custom', label: t('自定义'), baseUrl: '', hint: '' },
] as const

export const S3_PRESETS = [
  {
    id: 'aws',
    label: 'Amazon S3',
    regionPlaceholder: 'us-east-1',
    hint: t('Endpoint 留空即走 AWS 官方地址；Region 必须与桶所在区域一致。'),
  },
  {
    id: 'r2',
    label: 'Cloudflare R2',
    regionPlaceholder: 'auto',
    hint: t('Endpoint 填 https://<账户ID>.r2.cloudflarestorage.com，Region 固定填 auto。'),
  },
  {
    id: 'minio',
    label: 'MinIO',
    regionPlaceholder: 'us-east-1',
    hint: t('Endpoint 形如 http://192.168.1.10:9000（自建通常用 http）；Region 一般填 us-east-1。'),
  },
  {
    id: 'oss',
    label: t('阿里云 OSS'),
    regionPlaceholder: 'cn-hangzhou',
    hint: t('Endpoint 填 https://oss-cn-hangzhou.aliyuncs.com，Region 填 cn-hangzhou（按实际地域改）。'),
  },
  {
    id: 'cos',
    label: t('腾讯云 COS'),
    regionPlaceholder: 'ap-guangzhou',
    hint: t('Endpoint 填 https://cos.ap-guangzhou.myqcloud.com，Region 填 ap-guangzhou（按实际地域改）。'),
  },
  {
    id: 'obs',
    label: t('华为云 OBS'),
    regionPlaceholder: 'cn-north-4',
    hint: t('Endpoint 填 https://obs.cn-north-4.myhuaweicloud.com，Region 填 cn-north-4（按实际地域改）。'),
  },
  { id: 'custom', label: t('自定义'), regionPlaceholder: 'us-east-1', hint: '' },
] as const

/** 最小自动上传间隔档位（分钟），与桌面面板一致；服务端上限 4320（3 天） */
export const AUTO_SYNC_INTERVAL_PRESETS = [5, 15, 30, 60, 180, 360, 720, 1_440, 4_320] as const

export function formatCloudInterval(minutes: number): string {
  if (minutes >= 1_440 && minutes % 1_440 === 0) {
    const days = minutes / 1_440
    return days === 1 ? t('1 天') : t('{days} 天', { days })
  }
  if (minutes >= 60 && minutes % 60 === 0) {
    const hours = minutes / 60
    return hours === 1 ? t('1 小时') : t('{hours} 小时', { hours })
  }
  return minutes === 1 ? t('1 分钟') : t('{minutes} 分钟', { minutes })
}

export function emptyCloudSyncForm(): CloudSyncForm {
  return {
    provider: PROVIDER_WEBDAV,
    webdavBaseUrl: '',
    webdavUsername: '',
    webdavPassword: '',
    webdavUserAgent: '',
    s3Region: '',
    s3Bucket: '',
    s3AccessKeyId: '',
    s3SecretAccessKey: '',
    s3Endpoint: '',
    s3UrlStyle: S3_URL_STYLE_AUTO,
    s3UserAgent: '',
    syncPassword: '',
    enabled: false,
    autoSync: false,
    autoSyncIntervalMinutes: 5,
    remoteRoot: 'agent2api-sync',
    profile: 'default',
  }
}

export function cloudSyncFormFromView(view: CloudSyncView | null | undefined): CloudSyncForm {
  if (!view) return emptyCloudSyncForm()
  return {
    provider: view.provider === PROVIDER_S3 ? PROVIDER_S3 : PROVIDER_WEBDAV,
    webdavBaseUrl: view.webdav?.baseUrl || '',
    webdavUsername: view.webdav?.username || '',
    // 密码不回显：留空 = 沿用后端已保存的那份（服务端口径）
    webdavPassword: '',
    webdavUserAgent: view.webdav?.userAgent || '',
    s3Region: view.s3?.region || '',
    s3Bucket: view.s3?.bucket || '',
    s3AccessKeyId: view.s3?.accessKeyId || '',
    s3SecretAccessKey: '',
    s3Endpoint: view.s3?.endpoint || '',
    s3UrlStyle: view.s3?.urlStyle || S3_URL_STYLE_AUTO,
    s3UserAgent: view.s3?.userAgent || '',
    syncPassword: '',
    enabled: view.enabled === true,
    autoSync: view.autoSync === true,
    autoSyncIntervalMinutes: Number.isFinite(Number(view.autoSyncIntervalMinutes))
      && Number(view.autoSyncIntervalMinutes) > 0
      ? Number(view.autoSyncIntervalMinutes)
      : 5,
    remoteRoot: view.remoteRoot || 'agent2api-sync',
    profile: view.profile || 'default',
  }
}

/** PUT/POST /api/cloud-sync* 的整份表单载荷（与桌面 `payloadOf` 逐字段一致） */
export function cloudSyncPayload(form: CloudSyncForm): Record<string, unknown> {
  return {
    provider: form.provider,
    webdavBaseUrl: form.webdavBaseUrl,
    webdavUsername: form.webdavUsername,
    webdavPassword: form.webdavPassword,
    webdavUserAgent: form.webdavUserAgent,
    s3Region: form.s3Region,
    s3Bucket: form.s3Bucket,
    s3AccessKeyId: form.s3AccessKeyId,
    s3SecretAccessKey: form.s3SecretAccessKey,
    s3Endpoint: form.s3Endpoint,
    s3UrlStyle: form.s3UrlStyle || S3_URL_STYLE_AUTO,
    s3UserAgent: form.s3UserAgent,
    syncPassword: form.syncPassword,
    enabled: form.enabled,
    autoSync: form.autoSync,
    autoSyncIntervalMinutes: form.autoSyncIntervalMinutes,
    remoteRoot: form.remoteRoot,
    profile: form.profile,
  }
}

export function parseCloudSyncInterval(raw: unknown): RetentionParseResult {
  const text = String(raw ?? '').trim()
  if (!text) {
    return {
      ok: false,
      message: t('{noun}不能为空（可填 {min}–{max}）', {
        noun: t('分钟'),
        min: 1,
        max: MAX_AUTO_SYNC_INTERVAL_MINUTES,
      }),
    }
  }
  if (!/^\d+$/.test(text)) return { ok: false, message: t('{noun}必须是整数', { noun: t('分钟') }) }
  const value = Number(text)
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_AUTO_SYNC_INTERVAL_MINUTES) {
    return {
      ok: false,
      message: t('{noun}必须在 {min}–{max} 之间（当前填的是 {text}）', {
        noun: t('分钟'),
        min: 1,
        max: MAX_AUTO_SYNC_INTERVAL_MINUTES,
        text,
      }),
    }
  }
  return { ok: true, value }
}

export function detectS3PresetId(endpoint: string, region: string): string {
  const raw = (endpoint || '').trim().toLowerCase()
  const trimmedRegion = (region || '').trim()
  if (raw.includes('myqcloud.com') || raw.includes('tencentcos.cn')) return 'cos'
  if (raw.includes('aliyuncs.com')) return 'oss'
  if (raw.includes('myhuaweicloud.')) return 'obs'
  if (raw.includes('r2.cloudflarestorage.com') || trimmedRegion === 'auto') return 'r2'
  if (!raw || raw.includes('amazonaws.com')) {
    if (trimmedRegion === 'ap-guangzhou') return 'cos'
    if (trimmedRegion === 'cn-hangzhou') return 'oss'
    if (trimmedRegion === 'cn-north-4') return 'obs'
    return 'aws'
  }
  if (raw.includes(':9000') || raw.includes('minio')) return 'minio'
  return 'custom'
}
