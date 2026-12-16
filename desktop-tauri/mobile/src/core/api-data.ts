import { ApiError, apiCall, authHeaders, handleRawAuthFailure, refreshPanelAuth, url } from './client'
import { t } from './i18n'
import {
  backupFilenameFromResponse,
  cloudSyncPayload,
  normalizeRestoreProgress,
  normalizeRestoreResult,
  normalizeRetention,
  parseBackupKeysHeader,
  parseBackupTablesHeader,
  type CloudSyncForm,
  type CloudSyncRemote,
  type CloudSyncView,
  type DatabaseTableStat,
  type RestoreProgress,
  type RestoreResult,
  type RetentionSettings,
} from './data-settings'

/**
 * 手机端「设置 → 数据」网络层（G-22 / S-12）。
 *
 * 全部走服务端已有的 HTTP 端点，不改 Rust：
 *   · 数据保留：GET/PUT  /api/retention
 *   · 数据存储：GET      /api/storage（在 api-extras.ts，S-12 已扩类型）
 *   · 整库备份：POST     /api/backup/download（JSON 进，octet-stream 出；
 *                        x-backup-tables / x-backup-keys / content-disposition 在响应头）
 *   · 整库恢复：POST     /api/backup/upload（multipart：password + backup）
 *                GET      /api/backup/progress（阶段进度，恢复期间每 500ms 轮询）
 *   · 云同步：  GET/PUT  /api/cloud-sync、POST /api/cloud-sync/test、
 *                GET /api/cloud-sync/remote、POST /api/cloud-sync/{upload,download,import-key}
 *
 * 桌面壳另有 POST /api/backup/export|import（body 是服务器本机绝对路径 filePath），
 * 那个路径只对桌面壳“选本机路径直读直写”有意义；手机上的文件在设备里，
 * 因此走上面的网页端 download/upload 通道，与桌面 web_shim.rs 同一口径。
 */

/* ─── 原始 fetch 的鉴权 / 错误归一（二进制与 multipart 走不了 apiCall） ── */

function errorTypeOf(payload: unknown): string {
  const error = (payload as { error?: unknown } | null)?.error
  if (error && typeof error === 'object' && 'type' in error) {
    const type = (error as { type?: unknown }).type
    return typeof type === 'string' ? type : ''
  }
  return ''
}

function errorMessageOf(payload: unknown, status: number): string {
  if (typeof payload === 'string' && payload.trim()) return payload.trim()
  if (payload && typeof payload === 'object') {
    const record = payload as { error?: unknown; message?: unknown }
    if (typeof record.error === 'string' && record.error) return record.error
    if (record.error && typeof record.error === 'object') {
      const message = (record.error as { message?: unknown }).message
      if (typeof message === 'string' && message) return message
    }
    if (typeof record.message === 'string' && record.message) return record.message
  }
  return `HTTP ${status}`
}

function parseJsonSafe(text: string): unknown {
  if (!text) return null
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

/**
 * 与 `apiCall` 同一套 401 静默续期：仅处理 `panel_login_required`
 * （刷新令牌换新 access 后重放一次）；其余状态原样交给调用方解析错误正文。
 */
async function rawFetch(
  path: string,
  buildInit: () => RequestInit,
  signal?: AbortSignal,
  retry = true,
): Promise<Response> {
  const init = { ...buildInit(), signal, cache: 'no-store' as RequestCache }
  let response: Response
  try {
    response = await fetch(url(path), init)
  } catch (error) {
    if (signal?.aborted || (error instanceof DOMException && error.name === 'AbortError')) {
      throw error
    }
    throw new ApiError(
      t('无法连接网关：{message}', {
        message: error instanceof Error ? error.message : String(error),
      }),
      0,
    )
  }
  if (response.status === 401) {
    const payload = parseJsonSafe(await response.clone().text().catch(() => ''))
    if (retry && errorTypeOf(payload) === 'panel_login_required') {
      const refreshed = await refreshPanelAuth()
      if (refreshed) return rawFetch(path, buildInit, signal, false)
      handleRawAuthFailure(401, payload)
    } else if (!retry && errorTypeOf(payload) === 'panel_login_required') {
      handleRawAuthFailure(401, payload)
    } else {
      handleRawAuthFailure(401, payload)
    }
  } else if (!response.ok) {
    const payload = parseJsonSafe(await response.clone().text().catch(() => ''))
    handleRawAuthFailure(response.status, payload)
  }
  return response
}

async function parseEnvelope<T>(response: Response): Promise<T> {
  const text = await response.text()
  const payload = parseJsonSafe(text)
  const envelope = payload as { success?: boolean; data?: unknown } | null
  const ok = response.status >= 200 && response.status < 300
  if (!ok || envelope?.success === false) {
    throw new ApiError(
      errorMessageOf(payload ?? text.trim(), response.status),
      response.status,
      errorTypeOf(payload),
    )
  }
  if (envelope && typeof envelope === 'object' && 'data' in envelope) {
    return envelope.data as T
  }
  return payload as T
}

/* ─── 数据保留 ─────────────────────────────────────────────── */

export async function loadRetention(signal?: AbortSignal): Promise<RetentionSettings> {
  const raw = await apiCall<unknown>('/api/retention', { signal })
  const next = normalizeRetention(raw)
  if (!next) throw new ApiError(t('数据保留设置响应不完整'), 502)
  return next
}

export async function saveRetention(
  patch: Partial<RetentionSettings>,
): Promise<RetentionSettings> {
  const raw = await apiCall<unknown>('/api/retention', { method: 'PUT', body: patch })
  const next = normalizeRetention(raw)
  if (!next) throw new ApiError(t('数据保留设置响应不完整'), 502)
  return next
}

/* ─── 整库备份 / 恢复 ──────────────────────────────────────── */

export type BackupProgressHandler = (
  percent: number | null,
  received: number,
  total: number | null,
) => void

export type ExportBackupOptions = {
  includeLogs: boolean
  password: string
  signal?: AbortSignal
  onProgress?: BackupProgressHandler
}

export type ExportBackupResult = {
  blob: Blob
  filename: string
  bytes: number
  tables: DatabaseTableStat[]
  includedKeys: string[]
  encrypted: true
}

/**
 * 生成并下载加密整库备份（POST /api/backup/download）。
 * 响应体是 `.a2ab` 二进制；表计数 / 密钥清单 / 文件名在响应头里。
 */
export async function exportBackup(options: ExportBackupOptions): Promise<ExportBackupResult> {
  const response = await rawFetch(
    '/api/backup/download',
    () => ({
      method: 'POST',
      headers: authHeaders({ Accept: '*/*', 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        includeLogs: options.includeLogs,
        password: options.password,
      }),
    }),
    options.signal,
  )
  if (!response.ok) {
    if (response.status === 413) {
      throw new ApiError(t('备份文件超过 2GB 上限，请改用精简导出（不含日志）后重试'), 413)
    }
    const text = await response.text().catch(() => '')
    const payload = parseJsonSafe(text)
    throw new ApiError(
      errorMessageOf(payload ?? text, response.status),
      response.status,
      errorTypeOf(payload),
    )
  }
  const contentType = (response.headers.get('content-type') || '').toLowerCase()
  if (!contentType.includes('application/octet-stream')) {
    const text = await response.text().catch(() => '')
    const payload = parseJsonSafe(text)
    throw new ApiError(
      errorMessageOf(payload ?? text, response.status),
      response.status,
      errorTypeOf(payload),
    )
  }

  const totalHeader = Number(response.headers.get('content-length'))
  const total = Number.isFinite(totalHeader) && totalHeader > 0 ? totalHeader : null
  let blob: Blob
  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader()
    const parts: BlobPart[] = []
    let received = 0
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      if (!chunk.value) continue
      parts.push(chunk.value as unknown as BlobPart)
      received += chunk.value.byteLength
      options.onProgress?.(
        total ? Math.min(99, Math.round((received / total) * 100)) : null,
        received,
        total,
      )
    }
    blob = new Blob(parts, { type: 'application/octet-stream' })
  } else {
    blob = await response.blob()
  }
  if (blob.size === 0) throw new ApiError(t('备份文件为空'), 0)
  if (total !== null && blob.size !== total) {
    throw new ApiError(t('备份未传输完整，请重试'), 0)
  }
  options.onProgress?.(100, blob.size, total)

  return {
    blob,
    filename: backupFilenameFromResponse(response.headers.get('content-disposition')),
    bytes: blob.size,
    tables: parseBackupTablesHeader(response.headers.get('x-backup-tables')),
    includedKeys: parseBackupKeysHeader(response.headers.get('x-backup-keys')),
    encrypted: true,
  }
}

/**
 * 上传备份文件并整库恢复（POST /api/backup/upload，multipart）。
 * 请求在恢复真正收口后才返回（可能几十秒到几分钟）；期间进度看 fetchBackupProgress。
 */
export async function restoreBackupFromFile(
  file: File,
  password: string,
  options: { signal?: AbortSignal } = {},
): Promise<RestoreResult> {
  const form = new FormData()
  form.append('password', password)
  form.append('backup', file, file.name)
  const response = await rawFetch(
    '/api/backup/upload',
    () => ({
      method: 'POST',
      headers: authHeaders({ Accept: 'application/json' }),
      body: form,
    }),
    options.signal,
  )
  if (response.status === 413) {
    throw new ApiError(t('备份文件超过 2GB 上限，请改用精简导出（不含日志）后重试'), 413)
  }
  const payload = await parseEnvelope<unknown>(response)
  return normalizeRestoreResult(payload)
}

export async function fetchBackupProgress(signal?: AbortSignal): Promise<RestoreProgress> {
  const raw = await apiCall<unknown>('/api/backup/progress', { signal, quiet: true })
  return normalizeRestoreProgress(raw)
}

/* ─── 云同步 ───────────────────────────────────────────────── */

export function fetchCloudSync(signal?: AbortSignal): Promise<CloudSyncView> {
  return apiCall<CloudSyncView>('/api/cloud-sync', { signal })
}

export function saveCloudSync(form: CloudSyncForm): Promise<CloudSyncView> {
  return apiCall<CloudSyncView>('/api/cloud-sync', {
    method: 'PUT',
    body: cloudSyncPayload(form),
  })
}

export function testCloudSync(
  form: CloudSyncForm,
): Promise<{ success?: boolean; remotePath?: string }> {
  return apiCall('/api/cloud-sync/test', {
    method: 'POST',
    body: cloudSyncPayload(form),
  })
}

export function fetchCloudSyncRemote(signal?: AbortSignal): Promise<CloudSyncRemote> {
  return apiCall<CloudSyncRemote>('/api/cloud-sync/remote', { signal })
}

export type CloudSyncUploadResult = {
  status?: string
  remotePath?: string
  bytes?: number
  snapshotId?: string
  rows?: Record<string, number>
}

export function uploadCloudSync(): Promise<CloudSyncUploadResult> {
  return apiCall<CloudSyncUploadResult>('/api/cloud-sync/upload', { method: 'POST', body: {} })
}

export type CloudSyncDownloadResult = {
  status?: string
  remotePath?: string
  deviceName?: string
  createdAt?: string
  snapshotId?: string
  applied?: unknown
  safetyBackup?: string
}

export function downloadCloudSync(): Promise<CloudSyncDownloadResult> {
  return apiCall<CloudSyncDownloadResult>('/api/cloud-sync/download', {
    method: 'POST',
    body: {},
  })
}

export function importCloudSyncKey(
  password: string,
): Promise<{ status?: string; keyFingerprint?: string; backup?: string | null }> {
  return apiCall('/api/cloud-sync/import-key', { method: 'POST', body: { password } })
}
