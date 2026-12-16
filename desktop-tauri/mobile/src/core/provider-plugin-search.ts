import type { ProviderPlugin } from './provider-plugins'
import { matchesProviderSourceFilter, type ProviderSourceFilter } from './provider-plugin-filter'

/**
 * 提供商插件列表的**搜索**（手机端）。
 *
 * ── 为什么单独一个文件 ────────────────────────────────────────
 * 与 `provider-plugin-filter.ts` 同一个思路：搜索词归一化、搜索文本拼装、过滤都是
 * 纯数据判定，不碰 React / 请求 / i18n，能直接跑单测（`mobile/test/`）。
 * `ProviderPluginsSection` 只负责画输入框与空态。
 *
 * ── 口径跟桌面走（`ui-islands/src/islands/plugins-rows.ts` 的 `searchText`）──
 * 桌面端把每条插件压成一行全小写文本（`searchText`）再做 `includes`：
 *   · native 目录条目（`storePlugins` / `communityWasmPlugins` / `customSourcePlugins`）：
 *     `id` / `name` / 描述 / `repository` / `sourceName` / 每个提供商 `id label`；
 *   · Magpie 推荐条目（桌面 `script-recommended` 行）：
 *     `name` / `source`（手机端落在 `id` 与 `installSource` 里）/ `repository` /
 *     `label`（手机端是 `name`）/ 来源档位文案 / 提供商 / 描述 / 各语言 `summary`。
 * 手机端 `ProviderPlugin` 是这两类行归一化后的同一个形状，所以这里把两边的字段并起来：
 *   id、name、summary、repository、homepage、sourceName、sourceId、category、
 *   publisher（Magpie 档位）、installSource、installVersion、providers[].id/label。
 *
 * ── 与来源筛选的关系 ──────────────────────────────────────────
 * 桌面是「先按 rail + 筛选条件过，再按 keyword 过」（`filterAndSortRows` 里的
 * `return !keyword || row.searchText.includes(keyword)`）。手机端的来源分段就是
 * 桌面的 ecosystem 筛选，所以同样做 **AND**：当前分段内再按搜索词过。
 * 搜索覆盖的数据范围仍是全量 `items`（官方 catalog + 社区 wasm + Magpie 推荐 +
 * 自定义源），「全部」桶下就是跨全部数据源搜。
 */

/** 搜索词归一化：去首尾空白 + 小写（与桌面 `deferredSearch.trim().toLocaleLowerCase()` 同口径）。 */
export function normalizeProviderSearchQuery(raw: string): string {
  return String(raw ?? '').trim().toLocaleLowerCase()
}

/**
 * 一条插件的可搜索文本（全小写）。字段与桌面 `searchText` 对齐；
 * 任何字段缺失 / 非字符串都按空串处理，不抛错。
 */
export function providerPluginSearchText(item: ProviderPlugin): string {
  const fields: Array<string | undefined> = [
    item.id,
    item.name,
    item.summary,
    item.repository,
    item.homepage,
    item.sourceName,
    item.sourceId,
    item.category,
    item.publisher,
    item.installSource,
    item.installVersion,
  ]
  for (const provider of item.providers ?? []) fields.push(provider.id, provider.label)
  return fields
    .filter((value): value is string => typeof value === 'string' && value.length > 0)
    .join(' ')
    .toLocaleLowerCase()
}

/** 这一条是否命中已归一化的搜索词（空词恒命中）。 */
export function matchesProviderSearch(item: ProviderPlugin, normalizedQuery: string): boolean {
  if (!normalizedQuery) return true
  return providerPluginSearchText(item).includes(normalizedQuery)
}

/**
 * 在当前来源分段内按搜索词过滤（先来源、后关键词，与桌面 `filterAndSortRows` 同序）。
 * 保持原顺序、不改入参。
 */
export function searchProviderPlugins(
  list: readonly ProviderPlugin[],
  filter: ProviderSourceFilter,
  rawQuery: string,
): ProviderPlugin[] {
  const query = normalizeProviderSearchQuery(rawQuery)
  return list.filter(item => matchesProviderSourceFilter(item, filter) && matchesProviderSearch(item, query))
}

/**
 * 只按搜索词在**全部分段**上数命中条数 —— 当前分段搜不到、但别的分段有匹配时，
 * 空态用它决定要不要给「查看全部」出口。
 */
export function countSearchMatchesEverywhere(list: readonly ProviderPlugin[], rawQuery: string): number {
  const query = normalizeProviderSearchQuery(rawQuery)
  if (!query) return list.length
  let count = 0
  for (const item of list) if (matchesProviderSearch(item, query)) count += 1
  return count
}
