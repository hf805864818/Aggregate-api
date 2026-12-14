/**
 * 商店目录条目的「可安装 / 未发布」判定 —— **纯数据函数**，无依赖。
 *
 * ── 为什么单独一个文件 ────────────────────────────────────────
 * 桌面端（`ui-islands/src/islands/plugins-rows.ts` / `plugins-catalog-model.ts` /
 * `plugins-cards.tsx`）与手机端（`mobile/src/core/provider-plugins.ts::isInstallable`）
 * 用的是同一份目录，但判据曾经过漂移：桌面按 `Boolean(item.version)` 放行，手机端
 * 额外认 `installMode === 'latest_release'`。官方目录（`catalog.json`）51 条的
 * `version` 全是 null（版本只在各自 GitHub Releases，服务端打
 * `installMode: "latest_release"`，见 `plugin_host/catalog.rs::mark_unversioned_official`），
 * 结果同一份数据两端计数不同：桌面「官方 0」，手机「官方 40」。
 *
 * 两端共用这里的一套判据，不再各写一份。`StorePlugin` 形状只做结构化匹配
 * （不 import 类型），保证本文件能被 `node --test` 直接类型擦除后运行。
 */

/** 最小结构：只取判定真正读的字段（`StorePlugin` 的子集）。 */
export type CatalogInstallabilityInput = {
  version?: string | null
  repository?: string | null
  error?: boolean | null
  installMode?: string | null
}

/** 服务端对无版本官方条目的标记（`mark_unversioned_official`）。 */
export const LATEST_RELEASE_INSTALL_MODE = 'latest_release'

/**
 * 目录条目有没有可安装的具体版本，或者安装时可按仓库最新 Release 解析版本。
 * 判据与手机端 `isInstallable` 一致；条目自身报错（协议 / ABI 不兼容）时保持不可装。
 */
export function catalogEntryInstallable(item: CatalogInstallabilityInput): boolean {
  const version = typeof item.version === 'string' ? item.version.trim() : ''
  if (version) return item.error !== true
  const hasRepo = Boolean(typeof item.repository === 'string' && item.repository.trim())
  return item.installMode === LATEST_RELEASE_INSTALL_MODE && hasRepo && item.error !== true
}

/**
 * 目录条目是不是真的「未发布」：既没有版本、也不能按 Release 解析。
 * 旧判据 `!item.version` 会把 40 条官方 `latest_release` 条目全部算成未发布。
 */
export function catalogEntryUnpublished(item: CatalogInstallabilityInput): boolean {
  return !catalogEntryInstallable(item)
}
