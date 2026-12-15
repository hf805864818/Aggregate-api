// S-124 / S-125 手动预热：跨组件共享的横幅状态（模块级 store，不依赖 React）。
// 手动预热在预热抽屉里发起并轮询 /api/maintenance/records/{id}，完成后关闭抽屉，
// 账号页顶部的状态横幅仍可看到进行中 / 完成统计并手动关闭。

import type { MaintenanceDetail } from '../../../ui-shared/maintenance-types'
import { t } from './i18n'

export type WarmupBannerState = {
  runId: string
  label: string
  status: MaintenanceDetail['status']
  refreshed: number
  skipped: number
  failed: number
  total: number
  error?: string
}

let banner: WarmupBannerState | null = null
const listeners = new Set<() => void>()

export function subscribeWarmupBanner(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getWarmupBanner(): WarmupBannerState | null {
  return banner
}

export function setWarmupBanner(next: WarmupBannerState | null): void {
  banner = next
  for (const listener of listeners) listener()
}

export function dismissWarmupBanner(): void {
  setWarmupBanner(null)
}

export function warmupBannerFromDetail(runId: string, label: string, detail: MaintenanceDetail): WarmupBannerState {
  return {
    runId,
    label,
    status: detail.status,
    refreshed: Number(detail.refreshed) || 0,
    skipped: Number(detail.skipped) || 0,
    failed: Number(detail.failed) || 0,
    total: Number(detail.total) || 0,
    error: detail.error || undefined,
  }
}

export function warmupProgressOf(state: Pick<WarmupBannerState, 'refreshed' | 'skipped' | 'failed' | 'total'>): {
  completed: number
  total: number
  percent: number
} {
  const completed = Math.max(0, state.refreshed) + Math.max(0, state.skipped) + Math.max(0, state.failed)
  const total = Math.max(0, state.total)
  return {
    completed,
    total,
    percent: total > 0 ? Math.max(0, Math.min(100, Math.round((completed / total) * 100))) : 0,
  }
}

export function warmupBannerText(state: WarmupBannerState): string {
  if (state.status === 'running') {
    const progress = warmupProgressOf(state)
    return t('{label}：正在预热中（{completed}/{total}），完成后将自动刷新余额…', {
      label: state.label,
      completed: progress.completed,
      total: progress.total,
    })
  }
  return t('{label}完成：成功 {ok} 项，跳过 {skip}，失败 {fail}', {
    label: state.label,
    ok: state.refreshed,
    skip: state.skipped,
    fail: state.failed,
  })
}

export function warmupBannerTone(state: WarmupBannerState): 'running' | 'failed' | 'done' {
  if (state.status === 'running') return 'running'
  return state.failed > 0 || state.status === 'failed' || state.status === 'interrupted' ? 'failed' : 'done'
}
