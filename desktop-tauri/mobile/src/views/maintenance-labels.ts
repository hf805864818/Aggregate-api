import { t } from '../core/i18n'
import type {
  MaintenanceItem,
  MaintenanceResultStatus,
  MaintenanceRunStatus,
  MaintenanceTaskId,
} from '../core/maintenance-api'

export function maintenanceLabel(id: MaintenanceTaskId): string {
  switch (id) {
    case 'credentialMaintenance': return t('凭证维护')
    case 'accountWarmup': return t('账号预热')
    case 'modelRefresh': return t('模型目录更新')
    case 'updateCheck': return t('软件检查更新')
    case 'pluginCatalogCheck': return t('社区插件检查')
    case 'magpiePluginCheck': return t('Magpie 插件检查')
    default: return id
  }
}

export function maintenanceDescription(id: MaintenanceTaskId): string {
  switch (id) {
    case 'credentialMaintenance': return t('仅维护过期或即将过期的凭证')
    case 'accountWarmup': return t('按周期或满额状态发送极简对话，提前启动每周或 5 小时重置倒计时')
    case 'modelRefresh': return t('逐个提供商更新模型目录，模型基础信息单独列出结果')
    case 'updateCheck': return t('定期向官网检查软件新版本；与「更新设置」同步')
    case 'pluginCatalogCheck': return t('刷新社区插件目录并检查更新，支持自动升级已签名插件')
    case 'magpiePluginCheck': return t('刷新 Magpie 官方与 GitHub 清单，并检查已安装脚本插件更新')
    default: return ''
  }
}

export function maintenanceActionLabel(id: MaintenanceTaskId): string {
  if (id === 'accountWarmup') return t('立即预热')
  if (id === 'modelRefresh') return t('立即更新')
  return t('立即检查')
}

export function maintenanceSourceLabel(source: string): string {
  if (source === 'manual') return t('手动触发')
  if (source === 'passive') return t('客户端触发')
  return t('自动触发')
}

export function maintenanceStatusLabel(status: MaintenanceRunStatus | string): string {
  switch (status) {
    case 'running': return t('执行中…')
    case 'completed': return t('已完成')
    case 'partial': return t('部分失败')
    case 'failed': return t('失败')
    case 'skipped': return t('全部跳过')
    case 'interrupted': return t('执行中断')
    default: return status
  }
}

export function maintenanceStatusTone(
  status: MaintenanceRunStatus | string | undefined,
): 'neutral' | 'primary' | 'success' | 'warning' | 'danger' {
  if (status === 'running') return 'primary'
  if (status === 'completed') return 'success'
  if (status === 'failed') return 'danger'
  if (status === 'partial' || status === 'interrupted') return 'warning'
  return 'neutral'
}

export function maintenanceResultLabel(status: MaintenanceResultStatus): string {
  if (status === 'refreshed') return t('成功')
  if (status === 'failed') return t('失败')
  return t('跳过')
}

export function maintenanceResultTone(status: MaintenanceResultStatus): 'success' | 'danger' | 'neutral' {
  if (status === 'refreshed') return 'success'
  if (status === 'failed') return 'danger'
  return 'neutral'
}

export function formatShortStamp(value: number | null | undefined): string {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  const pad = (n: number) => String(n).padStart(2, '0')
  const now = new Date()
  const hhmm = `${pad(date.getHours())}:${pad(date.getMinutes())}`
  if (
    date.getFullYear() === now.getFullYear()
    && date.getMonth() === now.getMonth()
    && date.getDate() === now.getDate()
  ) {
    return hhmm
  }
  return `${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${hhmm}`
}

export function formatFullStamp(value: number | null | undefined): string {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  return date.toLocaleString(undefined, { hour12: false })
}

export function formatDurationText(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return '—'
  return t('{n} 秒', { n: Number((ms / 1000).toFixed(1)) })
}

function localizeMessage(message: string): string {
  switch (message) {
    case '凭证未过期或临期': return t('凭证未过期或临期')
    case '登录授权已失效，需要重新登录该账号': return t('登录授权已失效，需要重新登录该账号')
    case '任务正在执行中，请稍候': return t('任务正在执行中，请稍候')
    case '刚刚已执行，请稍后重试': return t('刚刚已执行，请稍后重试')
    case '已经是最新版本': return t('已经是最新版本')
    case '发现新版本，手动检查不自动升级': return t('发现新版本，手动检查不自动升级')
    case '发现新版本，可前往插件页更新': return t('发现新版本，可前往插件页更新')
    case '当前没有可用的目录账号': return t('当前没有可用的目录账号')
    case '沿用缓存，尚未到刷新时间': return t('沿用缓存，尚未到刷新时间')
    case '执行中断，结果可能已部分生效，请先核对账号状态': return t('执行中断，结果可能已部分生效，请先核对账号状态')
    case '上次执行中断，没有完整结果；请核对账号状态': return t('上次执行中断，没有完整结果；请核对账号状态')
    default: return message
  }
}

export function maintenanceMessage(message: string): string {
  return localizeMessage(message)
}

export function maintenanceItemChange(item: MaintenanceItem, taskId: MaintenanceTaskId): string {
  if (taskId === 'modelRefresh') {
    if (item.status !== 'refreshed') return t('未变更')
    return item.count == null ? '—' : t('{n} 个模型', { n: item.count })
  }
  if (taskId === 'credentialMaintenance') {
    if (item.status !== 'refreshed') return t('未变更')
    return item.expiresBefore && item.expiresAfter && item.expiresAfter > item.expiresBefore
      ? t('有效期已延长')
      : t('凭证已更新')
  }
  const label = item.changeLabel
  if (!label) return item.status === 'refreshed' ? t('已完成') : t('未变更')
  switch (label) {
    case '已启动倒计时': return t('已启动倒计时')
    case '已跳过': return t('已跳过')
    case '冷却中': return t('冷却中')
    case '预热失败': return t('预热失败')
    case '已是最新': return t('已是最新')
    case '检查失败': return t('检查失败')
    case '拉取失败': return t('拉取失败')
    case '自动更新失败': return t('自动更新失败')
    case '已停止支持': return t('已停止支持')
    case '信息异常': return t('信息异常')
    case '未在目录中': return t('未在目录中')
    case '已切换通道': return t('已切换通道')
  }
  const found = /^发现 (.+)$/.exec(label)
  if (found) return t('发现 {version}', { version: found[1] })
  const upgraded = /^已升至 (.+)$/.exec(label)
  if (upgraded) return t('已升至 {version}', { version: upgraded[1] })
  const updatable = /^可更新 (.+)$/.exec(label)
  if (updatable) return t('可更新 {version}', { version: updatable[1] })
  const total = /^共 (\d+) 个$/.exec(label)
  if (total) return t('共 {n} 个', { n: total[1] })
  return label
}

export function maintenanceItemMessage(item: MaintenanceItem, taskId: MaintenanceTaskId): string {
  if (item.fixed) return t('该提供商使用固定模型清单')
  if (item.message) return localizeMessage(item.message)
  if (item.status === 'refreshed') {
    if (taskId === 'credentialMaintenance') return t('已续期并确认凭证更新')
    if (taskId === 'modelRefresh') return t('已获取最新模型目录')
    if (taskId === 'updateCheck') return t('已完成版本检查')
    if (taskId === 'pluginCatalogCheck') return t('已完成社区插件检查与更新')
    return t('已完成 Magpie 插件检查')
  }
  if (item.status === 'skipped') return t('本次无需更新，沿用现有状态')
  return t('未返回失败原因')
}

export function maintenanceTargetTitle(taskId: MaintenanceTaskId | undefined): string {
  if (taskId === 'updateCheck') return t('检查对象')
  if (taskId === 'pluginCatalogCheck') return t('插件')
  if (taskId === 'magpiePluginCheck') return t('插件 / 清单')
  return t('提供商')
}

export function maintenanceScopeTitle(taskId: MaintenanceTaskId | undefined): string {
  if (taskId === 'updateCheck') return t('更新通道')
  if (taskId === 'pluginCatalogCheck') return t('当前版本')
  if (taskId === 'magpiePluginCheck') return t('版本 / 来源')
  return t('账号')
}

export function maintenanceChangeTitle(taskId: MaintenanceTaskId | undefined): string {
  if (taskId === 'credentialMaintenance') return t('凭证变化')
  if (taskId === 'accountWarmup') return t('预热结果')
  if (taskId === 'modelRefresh') return t('模型目录')
  return t('检查结果')
}
