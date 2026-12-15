import { apiCall } from './client'
import type {
  MaintenanceDetail,
  MaintenanceOverview,
  MaintenanceQuery,
  MaintenanceTask,
  MaintenanceTaskId,
  MaintenanceTaskPatch,
  WarmupConfig,
  WarmupConfigPayload,
} from '../../../ui-shared/maintenance-types'
import { buildMaintenanceQueryString } from './maintenance-model'

/**
 * 自动维护 HTTP API 封装（G-09 / S-84）。
 *
 * 与桌面端 web_shim 的映射逐条对齐（均非 Tauri 专属）：
 *   GET  /api/maintenance?…                      维护总览 + 6 类任务 + 记录
 *   GET  /api/maintenance/records/{id}           执行明细
 *   POST /api/maintenance/run/{taskId}           立即执行
 *   POST /api/maintenance/records/{id}/retry     重试整次或单项
 *   GET  /api/maintenance/warmup/config          账号预热配置
 *   POST /api/maintenance/warmup/config          保存预热配置
 *   POST /api/maintenance/warmup/manual          手动预热
 *   PATCH /api/scheduled-tasks/{taskId}          维护设置（开关/间隔等）
 */

export type {
  MaintenanceDetail,
  MaintenanceItem,
  MaintenanceOverview,
  MaintenanceQuery,
  MaintenanceResultStatus,
  MaintenanceRun,
  MaintenanceRunStatus,
  MaintenanceSource,
  MaintenanceTask,
  MaintenanceTaskId,
  MaintenanceTaskPatch,
  ProviderWarmupRule,
  WarmupAccountOption,
  WarmupConfig,
  WarmupConfigPayload,
  WarmupGroupOption,
  WarmupProviderOption,
  WarmupScheduleMode,
  WarmupWindowTarget,
} from '../../../ui-shared/maintenance-types'

export function fetchMaintenanceOverview(
  query: MaintenanceQuery,
  signal?: AbortSignal,
): Promise<MaintenanceOverview> {
  return apiCall<MaintenanceOverview>(`/api/maintenance${buildMaintenanceQueryString(query)}`, { signal })
}

export function fetchMaintenanceDetail(id: string, signal?: AbortSignal): Promise<MaintenanceDetail> {
  return apiCall<MaintenanceDetail>(`/api/maintenance/records/${encodeURIComponent(id)}`, { signal })
}

export function runMaintenanceTask(taskId: MaintenanceTaskId): Promise<MaintenanceDetail> {
  return apiCall<MaintenanceDetail>(`/api/maintenance/run/${encodeURIComponent(taskId)}`, {
    method: 'POST',
    body: {},
  })
}

export function retryMaintenanceRecord(id: string, itemId?: string): Promise<MaintenanceDetail> {
  return apiCall<MaintenanceDetail>(`/api/maintenance/records/${encodeURIComponent(id)}/retry`, {
    method: 'POST',
    body: itemId ? { itemId } : {},
  })
}

export function fetchWarmupConfig(signal?: AbortSignal): Promise<WarmupConfigPayload> {
  return apiCall<WarmupConfigPayload>('/api/maintenance/warmup/config', { signal })
}

export function saveWarmupConfig(config: WarmupConfig): Promise<{ config: WarmupConfig; task?: MaintenanceTask }> {
  return apiCall<{ config: WarmupConfig; task?: MaintenanceTask }>('/api/maintenance/warmup/config', {
    method: 'POST',
    body: { config },
  })
}

export type ManualWarmupPayload = {
  accountIds: string[]
  targets: Record<string, Record<string, string>>
  onlyFullWindow: boolean
  windowTarget: 'weekly' | '5h' | 'either'
  prompt: string
}

export function runManualWarmup(payload: ManualWarmupPayload): Promise<MaintenanceDetail> {
  return apiCall<MaintenanceDetail>('/api/maintenance/warmup/manual', {
    method: 'POST',
    body: payload,
  })
}

export function saveMaintenanceTaskSetting(
  taskId: MaintenanceTaskId,
  patch: MaintenanceTaskPatch,
): Promise<MaintenanceTask> {
  return apiCall<MaintenanceTask>(`/api/scheduled-tasks/${encodeURIComponent(taskId)}`, {
    method: 'PATCH',
    body: patch,
  })
}
