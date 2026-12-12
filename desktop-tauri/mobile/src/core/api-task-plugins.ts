import { apiCall } from './client'
import type {
  SandboxOutcome,
  TaskJob,
  TaskJobRun,
  TaskJobsPayload,
  TaskPluginsPayload,
} from '../../../ui-shared/task-plugins-types'

export function fetchTaskPlugins(signal?: AbortSignal): Promise<TaskPluginsPayload> {
  return apiCall<TaskPluginsPayload>('/api/task-plugins', { signal })
}

export function fetchTaskJobs(signal?: AbortSignal): Promise<TaskJobsPayload> {
  return apiCall<TaskJobsPayload>('/api/task-jobs', { signal })
}

export function createTaskJob(payload: Record<string, unknown>): Promise<{ job: TaskJob }> {
  return apiCall<{ job: TaskJob }>('/api/task-jobs', { method: 'POST', body: payload })
}

export function updateTaskJob(id: string, payload: Record<string, unknown>): Promise<{ job: TaskJob }> {
  return apiCall<{ job: TaskJob }>(`/api/task-jobs/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: payload,
  })
}

export function patchTaskJob(id: string, payload: { enabled?: boolean; proxyId?: string }): Promise<{ job: TaskJob }> {
  return apiCall<{ job: TaskJob }>(`/api/task-jobs/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: payload,
  })
}

export function deleteTaskJob(id: string): Promise<{ deleted: boolean }> {
  return apiCall<{ deleted: boolean }>(`/api/task-jobs/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  })
}

export function runTaskJobNow(id: string): Promise<{ outcome: SandboxOutcome }> {
  return apiCall<{ outcome: SandboxOutcome }>(`/api/task-jobs/${encodeURIComponent(id)}/run`, {
    method: 'POST',
    body: {},
    noAuthReplay: true,
  })
}

export function stopTaskJob(id: string): Promise<{ stopped: boolean }> {
  return apiCall<{ stopped: boolean }>(`/api/task-jobs/${encodeURIComponent(id)}/stop`, {
    method: 'POST',
    body: {},
  })
}

export function triggerTaskJobAction(
  id: string,
  actionId: string,
  values: Record<string, unknown>,
): Promise<{ outcome: SandboxOutcome; job?: TaskJob }> {
  return apiCall<{ outcome: SandboxOutcome; job?: TaskJob }>(
    `/api/task-jobs/${encodeURIComponent(id)}/action`,
    {
      method: 'POST',
      body: { actionId, values },
      noAuthReplay: true,
    },
  )
}

/**
 * Cron 校验预览（`POST /api/task-jobs/cron-preview`）。
 *
 * 与 `validate-cron` 的分工：那条非法时回 400，这条恒回 200 并带上 `valid`
 * 与失败原因，正适合「边输边看」的表单预览 —— 不用把 400 当异常处理，
 * 也不会触发全局的鉴权/权限升级逻辑（`quiet`）。
 *
 * 条数上限在服务端：`api::task_jobs::cron_preview` 固定
 * `preview_next_runs(expr, tz, 3)`，所以 `nextRuns` 最多 3 条。
 * 手机端按返回长度渲染，不假设一定是 5 条。
 */
export type CronPreviewResult = {
  valid: boolean
  nextRunAt?: number
  nextRuns?: number[]
  error?: string
}

export function previewTaskCron(cronExpression: string, timezone: string): Promise<CronPreviewResult> {
  return apiCall<CronPreviewResult>('/api/task-jobs/cron-preview', {
    method: 'POST',
    body: { cronExpression, timezone },
    quiet: true,
  })
}

/** 复制任务（`POST /api/task-jobs/{id}/duplicate`），返回新建出来的那一条。 */
export function duplicateTaskJob(id: string): Promise<{ job: TaskJob }> {
  return apiCall<{ job: TaskJob }>(`/api/task-jobs/${encodeURIComponent(id)}/duplicate`, {
    method: 'POST',
    body: {},
  })
}

export function fetchTaskJobRuns(id: string, limit = 50): Promise<{ runs: TaskJobRun[] }> {
  return apiCall<{ runs: TaskJobRun[] }>(
    `/api/task-jobs/${encodeURIComponent(id)}/runs?limit=${limit}`,
  )
}

export function clearTaskJobRuns(id: string): Promise<{ cleared: boolean }> {
  return apiCall<{ cleared: boolean }>(`/api/task-jobs/${encodeURIComponent(id)}/runs`, {
    method: 'DELETE',
  })
}

export function updateTaskPluginNotifyPermission(
  pluginId: string,
  notifyAllowed: boolean,
): Promise<unknown> {
  return apiCall(`/api/task-plugins/${encodeURIComponent(pluginId)}`, {
    method: 'PATCH',
    body: { notifyAllowed },
  })
}

export function updateTaskPluginCaptchaPermission(
  pluginId: string,
  captchaAllowed: boolean,
): Promise<unknown> {
  return apiCall(`/api/task-plugins/${encodeURIComponent(pluginId)}`, {
    method: 'PATCH',
    body: { captchaAllowed },
  })
}

export type MobileTaskCaptchaTask = {
  requestId: string
  pluginId: string
  pluginName: string
  jobId: string
  jobName: string
  title: string
  engine: 'aliyun' | 'geetest' | 'alicom4'
  config: Record<string, unknown>
  expiresAt: number
  remainingMs: number
}

export function pollTaskCaptcha(
  clientId: string,
  ready: boolean,
): Promise<{ active?: boolean; task?: MobileTaskCaptchaTask | null }> {
  return apiCall('/api/task-plugins/captcha/poll', {
    method: 'POST',
    body: { clientId, ready },
    quiet: true,
  })
}

export function completeTaskCaptcha(payload: {
  clientId: string
  requestId: string
  status: 'verified' | 'cancelled' | 'timeout' | 'failed'
  result?: Record<string, unknown>
}): Promise<{ accepted?: boolean }> {
  return apiCall('/api/task-plugins/captcha/complete', {
    method: 'POST',
    body: payload,
    quiet: true,
  })
}
