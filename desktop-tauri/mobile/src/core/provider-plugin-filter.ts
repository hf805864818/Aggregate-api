import type { ProviderPlugin, ProviderPluginSource } from './provider-plugins'

/**
 * 提供商插件列表的**来源筛选**（手机端）。
 *
 * ── 为什么单独一个文件 ────────────────────────────────────────
 * 「哪些条目算官方 / 社区 / 自定义」是纯数据判定，与 React、请求、toast 都无关。
 * 抽出来放在这里有两个好处：
 *   · `ProviderPluginsSection` 只负责画，判据不散在 JSX 里；
 *   · 能直接跑单测（`mobile/test/provider-plugin-filter.test.ts`），不用起浏览器。
 *
 * ── 五个桶怎么分 ──────────────────────────────────────────────
 * 「全部 / 官方 / 社区 / Magpie / 自定义」是用户视角的五格，而服务端的来源枚举有五类
 * （`ProviderPluginSource`）：
 *   · `official`       → 官方
 *   · `community_wasm` → 社区
 *   · `magpie`         → Magpie 脚本插件（OpenCode / Pi / Magpie 提供商脚本，
 *                         按上游推荐目录安装；桌面端「Magpie 插件」栏的同一批条目）
 *   · `custom_source`  → 自定义（用户自己配的源）
 *   · `github_repo`    → 自定义（从 GitHub 仓库地址直接装的，也是用户自己指定的来源）
 *   · `local`          → 自定义（手工放进来的包，来源不明但肯定不是官方 / 社区）
 * 后两类没有单独的格子：给它们各开一格会让底部分段再多两格，而这两个来源
 * 在真实使用里极少；归进「自定义」既不丢条目，也让
 * 「官方 + 社区 + Magpie + 自定义 = 全部」
 * 这条恒等式永远成立 —— 每个条目恰好落进一个桶，条数加起来对得上总数。
 */

/** 分段筛选的五个取值（`all` 是默认）。 */
export type ProviderSourceFilter = 'all' | 'official' | 'community' | 'magpie' | 'custom' | 'installed'

/** 条数表：键与分段一一对应，界面直接拿它拼「官方 51」。 */
export type ProviderSourceCounts = Record<ProviderSourceFilter, number>

/** 单个来源 → 它属于哪个桶。 */
export function providerSourceBucket(source: ProviderPluginSource): Exclude<ProviderSourceFilter, 'all'> {
  if (source === 'official') return 'official'
  if (source === 'community_wasm') return 'community'
  if (source === 'magpie') return 'magpie'
  return 'custom'
}

export function providerSourceOf(item: {
  source: ProviderPluginSource
  sourceId?: string
  sourceKind?: string
}): ProviderPluginSource {
  if (item.source === 'official' && (item.sourceKind === 'custom_source' || item.sourceId)) {
    return 'custom_source'
  }
  return item.source
}

/** 这条插件是不是命中当前筛选。 */
export function matchesProviderSourceFilter(item: ProviderPlugin, filter: ProviderSourceFilter): boolean {
  if (filter === 'all') return true
  // 「已安装」不是来源桶，而是一个横跨各来源的状态筛选（官方 / 社区 / Magpie / 自定义 都可能装过）。
  if (filter === 'installed') return item.installed === true
  return providerSourceBucket(providerSourceOf(item)) === filter
}

/** 筛出当前分段要显示的条目（顺序原样保留：已装在前、其余按目录顺序）。 */
export function filterProviderPlugins(
  list: readonly ProviderPlugin[],
  filter: ProviderSourceFilter,
): ProviderPlugin[] {
  return filter === 'all' ? [...list] : list.filter(item => matchesProviderSourceFilter(item, filter))
}

/**
 * 各段条数。`all` 是**列表长度**而不是几个桶相加 —— 相加会把重复 id 之类的
 * 异常情况算错，而「全部」本来就该等于「我现在看得见多少条」。
 */
export function countProviderSources(list: readonly ProviderPlugin[]): ProviderSourceCounts {
  const counts: ProviderSourceCounts = { all: list.length, official: 0, community: 0, magpie: 0, custom: 0, installed: 0 }
  for (const item of list) {
    counts[providerSourceBucket(providerSourceOf(item))] += 1
    if (item.installed === true) counts.installed += 1
  }
  return counts
}
