/**
 * Magpie 脚本目录的状态读取（纯函数，供 `provider-plugins.ts` 与单测共用）。
 *
 * ── 为什么单独一个文件 ────────────────────────────────────────
 * 这两个函数只做形状归一，不碰网络与 React；单独成文件后 node --test 能直接
 * `import` 它（`provider-plugins.ts` 依赖 `./client`，ESM 下无扩展名导入在
 * node 里解析不了），单测不必为它起 vite / tsc。
 *
 * 服务端字段（`script/catalog/cache.rs::status` + `snapshot_store`）：
 *   `scope=store` 的 `scripts.catalog` = `{ refreshing, marketCheckedAt,
 *   marketError, githubCheckedAt, githubError, … }`。
 */

/** `scope=store` 三层目录汇总出的刷新状态。 */
export type ScriptCatalogMeta = {
  /** 三层目录里最近一次成功刷新的时间（毫秒）；都没成功过为 0。 */
  lastCheckedAt: number
  /** 服务端此刻是否有任何一层正在刷新。 */
  checking: boolean
  /** Magpie 脚本目录的上次失败原因（空串 = 没失败过或还没拉过）。 */
  scriptCatalogError: string
}

/** `POST /api/plugins/scripts/catalog/refresh` 返回的 status 信封归一结果。 */
export type ScriptCatalogRefreshStatus = {
  refreshing: boolean
  /** Magpie 官方目录上次成功拉取的时间（毫秒）；没拉过为 0。 */
  checkedAt: number
  /** 上次失败原因（空串 = 没失败）。 */
  error: string
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

function flag(value: unknown): boolean {
  return value === true
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/**
 * 从 `scope=store` 的三层目录里取「上次刷新」「正在刷新」与 Magpie 失败原因。
 *
 * `catalog.checkedAt` 是官网目录上次成功的时间，社区那份在同一位置，Magpie 脚本
 * 目录在 `scripts.catalog.marketCheckedAt`。三个取最大值：只要有一层拉成功过，
 * 空列表上就该显示一个「我们确实试过」的时间，而不是一片空白。Magpie 层的
 * `marketError` 单独带出来：Magpie 桶空态要能区分「正在拉取」与「拉取失败
 * （点重试）」，失败原因只有这一处能给。
 */
export function readCatalogMeta(storeRaw: unknown): ScriptCatalogMeta {
  const store = isObject(storeRaw) ? storeRaw : {}
  const catalog = isObject(store.catalog) ? store.catalog : {}
  const community = isObject(store.communityWasmCatalog) ? store.communityWasmCatalog : {}
  const scripts = isObject(store.scripts) ? store.scripts : {}
  const scriptCatalog = isObject(scripts.catalog) ? scripts.catalog : {}
  return {
    lastCheckedAt: Math.max(
      count(catalog.checkedAt),
      count(community.checkedAt),
      count(scriptCatalog.marketCheckedAt),
    ),
    checking: flag(catalog.checking) || flag(community.checking) || flag(scriptCatalog.refreshing),
    scriptCatalogError: text(scriptCatalog.marketError),
  }
}

/**
 * 读 `scripts/catalog/refresh` 的 status 信封。任何缺字段都按「没有信息」处理，
 * 不让 Magpie 层的形状问题影响主目录的刷新结果。
 */
export function readScriptCatalogStatus(payload: unknown): ScriptCatalogRefreshStatus | null {
  if (!isObject(payload)) return null
  return {
    refreshing: flag(payload.refreshing),
    checkedAt: count(payload.marketCheckedAt),
    error: text(payload.marketError),
  }
}
