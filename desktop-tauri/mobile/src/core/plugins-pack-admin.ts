import { ApiError, apiCall } from './client'
import {
  normalizeCaptchaPool,
  normalizeClineHeaders,
  normalizePluginTasks,
  type CaptchaPoolKey,
  type CaptchaPoolSettings,
  type ClineHeadersState,
  type PluginTaskRow,
} from './plugins-pack-admin-model'

export type {
  CaptchaPoolField,
  CaptchaPoolKey,
  CaptchaPoolSettings,
  ClineHeaderRow,
  ClineHeadersState,
  PluginTaskRow,
  PluginTaskRun,
} from './plugins-pack-admin-model'
export {
  buildClineOverrides,
  CAPTCHA_POOL_FIELDS,
  clineRowsFrom,
  isCheckinTask,
  isEnvironmentActionTask,
  latestTaskRunSummary,
  normalizeCaptchaPool,
  normalizeClineHeaders,
  normalizePluginTasks,
  packTaskRows,
  parseTaskTimes,
  pluginTaskRunning,
  sameStringMap,
  showsClineHeaders,
  showsZcodeCaptchaPool,
  taskActionLabel,
  taskKey,
  validateCaptchaPoolField,
} from './plugins-pack-admin-model'

/**
 * 插件专属管理面板接口（S-89）。
 *
 *   GET/PUT  /api/cline/headers      Cline 伪装头覆盖表（GET 回 {overrides, defaults, effective}）
 *   GET/PUT  /api/zcode/captcha-pool 验证码令牌池补货节奏（GET/PUT 同形状）
 *   GET/PATCH /api/plugins/tasks     后台维护任务（PATCH 回 {tasks}）
 *   POST     /api/plugins/tasks/run  立即执行 {provider, task, background: true}
 *
 * 读路径 `quiet: true`（这些端点都不在只读 Key 白名单里，403 由面板画锁定态）。
 */
export async function fetchClineHeaders(signal?: AbortSignal): Promise<ClineHeadersState> {
  return normalizeClineHeaders(await apiCall<unknown>('/api/cline/headers', { signal, quiet: true }))
}

export async function saveClineHeaders(overrides: Record<string, string>): Promise<ClineHeadersState> {
  return normalizeClineHeaders(
    await apiCall<unknown>('/api/cline/headers', { method: 'PUT', body: { overrides } }),
  )
}

export async function fetchCaptchaPool(signal?: AbortSignal): Promise<CaptchaPoolSettings> {
  return normalizeCaptchaPool(
    await apiCall<unknown>('/api/zcode/captcha-pool', { signal, quiet: true }),
  )
}

export async function saveCaptchaPoolField(key: CaptchaPoolKey, value: number): Promise<CaptchaPoolSettings> {
  return normalizeCaptchaPool(
    await apiCall<unknown>('/api/zcode/captcha-pool', { method: 'PUT', body: { [key]: value } }),
  )
}

export async function fetchPluginTasks(signal?: AbortSignal): Promise<PluginTaskRow[]> {
  return normalizePluginTasks(await apiCall<unknown>('/api/plugins/tasks', { signal, quiet: true }))
}

export async function configurePluginTask(
  provider: string,
  task: string,
  settings: { enabled?: boolean; times?: string[] },
): Promise<PluginTaskRow[]> {
  return normalizePluginTasks(
    await apiCall<unknown>('/api/plugins/tasks', {
      method: 'PATCH',
      body: { provider, task, settings },
    }),
  )
}

export async function runPluginTask(provider: string, task: string): Promise<{ accepted?: boolean }> {
  return apiCall<{ accepted?: boolean }>('/api/plugins/tasks/run', {
    method: 'POST',
    body: { provider, task, background: true },
  })
}

/** 401 / 403 判定（面板锁定态：需要管理员会话或管理员 Key）。 */
export function isPackAdminAccessDenied(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 401 || error.status === 403)
}
