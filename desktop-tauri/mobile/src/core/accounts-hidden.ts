// N-06 未显示账号抽屉（纯逻辑）。
//
// 数据来自 GET /api/accounts 的 `hiddenAccounts`（服务端 hidden_accounts::summary 只给
// 数量与提供商元数据，不含凭证），再叠加 GET /api/plugins/startup 的实时启动态：
// 与桌面 ui-shared/plugin-startup.ts::hiddenWithStartup 同一套判定，只是把快照显式传入，
// 不依赖桌面模块级 store，便于单测与在抽屉里手动刷新。

import type {
  HiddenAccountProvider,
  HiddenAccountReason,
  HiddenAccountsSummary,
} from '../../../ui-shared/plugins'
import type { PluginStartupSnapshot } from '../../../ui-shared/plugin-startup'
import { pluginFailed, pluginPending } from '../../../ui-shared/plugin-startup'
import { hiddenFailed, hiddenInFilter, type HiddenFilter } from '../../../ui-shared/plugin-hidden'

export type { HiddenAccountProvider, HiddenAccountReason, HiddenAccountsSummary, HiddenFilter }

export const EMPTY_HIDDEN_SUMMARY: HiddenAccountsSummary = {
  total: 0,
  byProvider: {},
  providers: [],
}

const REASONS: readonly HiddenAccountReason[] = [
  'not_installed',
  'pack_disabled',
  'provider_disabled',
  'not_loaded',
  'loading',
  'load_failed',
  'load_timeout',
  'legacy_unsupported',
  'replaced_by_template',
]

function objectOf(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function normalizeProvider(raw: unknown): HiddenAccountProvider | null {
  const item = objectOf(raw)
  if (!item) return null
  const id = typeof item.id === 'string' ? item.id.trim() : ''
  if (!id) return null
  const count = Math.max(0, Math.round(Number(item.count) || 0))
  if (count <= 0) return null
  const reason = REASONS.includes(item.reason as HiddenAccountReason)
    ? (item.reason as HiddenAccountReason)
    : 'not_loaded'
  return {
    id,
    label: typeof item.label === 'string' && item.label.trim() ? item.label.trim() : id,
    count,
    reason,
    packId: typeof item.packId === 'string' ? item.packId : null,
    startup: item.startup && typeof item.startup === 'object' ? item.startup as HiddenAccountProvider['startup'] : null,
    templateKey: typeof item.templateKey === 'string' ? item.templateKey : null,
  }
}

/** 归一化服务端 / 会话里的 hiddenAccounts 摘要；缺失或畸形时回落空摘要。 */
export function normalizeHiddenSummary(raw: unknown): HiddenAccountsSummary {
  const data = objectOf(raw)
  if (!data) return { ...EMPTY_HIDDEN_SUMMARY, byProvider: {}, providers: [] }
  const providers = Array.isArray(data.providers)
    ? data.providers
        .map(normalizeProvider)
        .filter((item): item is HiddenAccountProvider => item !== null)
    : []
  const byProvider: Record<string, number> = {}
  for (const item of providers) byProvider[item.id] = item.count
  const declaredTotal = Number(data.total)
  const total = providers.length
    ? providers.reduce((sum, item) => sum + item.count, 0)
    : Number.isFinite(declaredTotal) && declaredTotal > 0 ? Math.round(declaredTotal) : 0
  return { total, byProvider, providers }
}

/**
 * 用插件启动态快照刷新隐藏原因（与桌面 hiddenWithStartup 逐分支一致）：
 * 已改用 API 模板（replaced_by_template）保持不动；其余按 startup.providers[id] 的
 * 启用状态 / 加载 phase 重新归类。快照缺少该 provider 时保留服务端给出的原因。
 */
export function mergeHiddenWithStartup(
  summary: HiddenAccountsSummary | null | undefined,
  snapshot: PluginStartupSnapshot | null | undefined,
): HiddenAccountsSummary {
  const base = normalizeHiddenSummary(summary)
  if (!snapshot?.providers) return base
  const providers = base.providers.map((item): HiddenAccountProvider => {
    if (item.reason === 'replaced_by_template') return item
    const live = snapshot.providers?.[item.id]
    if (!live) return item
    const liveStartup = live.startup || null
    if (item.startup && liveStartup && item.startup.updatedAt > liveStartup.updatedAt) return item
    if (liveStartup?.phase === 'unsupported') {
      return { ...item, packId: live.packId, startup: liveStartup, reason: 'legacy_unsupported' }
    }
    if (!live.enabled) {
      return {
        ...item,
        packId: live.packId,
        startup: liveStartup,
        reason: live.packEnabled ? 'provider_disabled' : 'pack_disabled',
      }
    }
    const reason: HiddenAccountReason = pluginFailed(liveStartup)
      ? liveStartup?.phase === 'timeout' ? 'load_timeout' : 'load_failed'
      : pluginPending(liveStartup) || live.available
        ? 'loading'
        : 'not_loaded'
    return { ...item, packId: live.packId, startup: liveStartup, reason }
  })
  return { ...base, providers }
}

export const HIDDEN_FILTERS: readonly HiddenFilter[] = ['all', 'loading', 'missing', 'disabled', 'broken']

export function hiddenFilterCounts(
  hidden: HiddenAccountsSummary,
): Record<HiddenFilter, number> {
  const counts: Record<HiddenFilter, number> = { all: 0, loading: 0, missing: 0, disabled: 0, broken: 0 }
  for (const item of hidden.providers) {
    counts.all++
    if (hiddenInFilter(item, 'loading')) counts.loading++
    if (hiddenInFilter(item, 'missing')) counts.missing++
    if (hiddenInFilter(item, 'disabled')) counts.disabled++
    if (hiddenInFilter(item, 'broken')) counts.broken++
  }
  return counts
}

export function hiddenBrokenCount(hidden: HiddenAccountsSummary): number {
  return hidden.providers.filter(hiddenFailed).length
}

export function hiddenLoadingCount(hidden: HiddenAccountsSummary): number {
  return hidden.providers.filter(item => hiddenInFilter(item, 'loading')).length
}

/**
 * 未显示账号抽屉里「去安装 / 去启用 / 查看原因 / 查看进度」是否应该打开
 * 手机端「补全缺失的插件」层：只有 `not_installed` / `legacy_unsupported` 走补全，
 * 其余原因（已停用 / 加载失败 / 加载中）与旧行为一致走插件页。
 */
export function hiddenOpensMissing(item: HiddenAccountProvider): boolean {
  return hiddenInFilter(item, 'missing')
}

/** 抽屉打开时是否需要短轮询插件启动态（有待就绪 / 未加载的组）。 */
export function hiddenNeedsPolling(hidden: HiddenAccountsSummary): boolean {
  return hidden.providers.some(item => item.reason !== 'replaced_by_template'
    && (hiddenInFilter(item, 'loading') || item.reason === 'not_loaded'))
}
