/**
 * 设置页「插件商店」入口的「已装 / 可更新」计数（纯逻辑）。
 *
 * 旧接口 `GET /api/plugin-store/catalog` 只含官方 WASM / 定时任务目录 + 本地 index +
 * builtin；提供商插件（官方 / 社区 wasm / 自定义源 / Magpie 脚本）只在
 * `GET /api/plugins?scope=store|installed` 的合并快照里。两边的 id 空间大体不重叠，
 * 但都出现的条目只算一次：按 id 取并集，任一来源标记为已装 / 可更新即计入。
 */
export type LegacyStoreCountItem = {
  id: string
  installed?: boolean
  updateAvailable?: boolean
}

export type ProviderStoreCountItem = {
  id: string
  installed?: boolean
  updateAvailable?: boolean
}

export type PluginStoreCounts = {
  installed: number
  updatable: number
  total: number
}

export function mergePluginStoreCounts(
  legacy: readonly LegacyStoreCountItem[],
  provider: readonly ProviderStoreCountItem[],
): PluginStoreCounts {
  const installed = new Set<string>()
  const updatable = new Set<string>()
  const all = new Set<string>()
  for (const item of legacy) {
    if (!item?.id) continue
    all.add(item.id)
    if (item.installed) installed.add(item.id)
    if (item.updateAvailable) updatable.add(item.id)
  }
  for (const item of provider) {
    if (!item?.id) continue
    all.add(item.id)
    if (item.installed) installed.add(item.id)
    if (item.updateAvailable) updatable.add(item.id)
  }
  return { installed: installed.size, updatable: updatable.size, total: all.size }
}
