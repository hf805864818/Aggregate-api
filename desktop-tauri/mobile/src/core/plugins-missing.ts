import { apiCall } from './client'
import { t } from './i18n'
import {
  installScriptPluginSource,
  installProviderPlugin,
  waitForProviderOperation,
  waitForScriptOperation,
} from './provider-plugins'
import type { PluginBatchItem } from './plugins-missing-model'

/**
 * 手机端「补全缺失插件」数据层。
 *
 * 数据来源：
 *   GET /api/plugins?scope=installed&icons=url → packs / updates / operations /
 *       accountCounts / hiddenAccounts / scripts.packages / scripts.identities /
 *       scripts.updates / scripts.operation
 *   GET /api/plugins?scope=store&icons=url     → catalog.plugins / communityWasmCatalog /
 *       customSources / scripts.recommendations
 *
 * 合并规则：installed 的字段是权威（已装状态 / 隐藏账号 / 身份映射），store 只补目录与
 * 推荐清单。store 读失败仍返回 installed 数据（能识别「已有已装脚本 + 身份映射」的
 * 缺失项，但推荐目录为空）；installed 读失败则直接抛出（缺少 hiddenAccounts 无法判定）。
 */

const INSTALLED_PATH = '/api/plugins?scope=installed&icons=url'
const STORE_PATH = '/api/plugins?scope=store&icons=url'

type Loose = Record<string, unknown>

function isObject(value: unknown): value is Loose {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError'
}

/** 合并已装与商店两份 payload 成 `pluginBatchItems` 需要的形状。 */
export function mergeMissingPluginsPayload(installedRaw: unknown, storeRaw: unknown): Loose {
  const installed = isObject(installedRaw) ? installedRaw : {}
  const store = isObject(storeRaw) ? storeRaw : {}
  const installedScripts = isObject(installed.scripts) ? installed.scripts : {}
  const storeScripts = isObject(store.scripts) ? store.scripts : {}
  const storeRecommendations = Array.isArray(storeScripts.recommendations)
    ? storeScripts.recommendations
    : Array.isArray(installedScripts.recommendations)
      ? installedScripts.recommendations
      : []
  return {
    ...installed,
    catalog: isObject(store.catalog) ? store.catalog : installed.catalog,
    communityWasmCatalog: isObject(store.communityWasmCatalog)
      ? store.communityWasmCatalog
      : installed.communityWasmCatalog,
    customSources: Array.isArray(store.customSources) ? store.customSources : installed.customSources,
    scripts: {
      ...installedScripts,
      recommended: storeScripts.recommended ?? installedScripts.recommended ?? null,
      recommendations: storeRecommendations,
      catalog: installedScripts.catalog ?? storeScripts.catalog,
    },
  }
}

export async function fetchMissingPluginsPayload(signal?: AbortSignal): Promise<Loose> {
  const [installedResult, storeResult] = await Promise.allSettled([
    apiCall<unknown>(INSTALLED_PATH, { signal }),
    apiCall<unknown>(STORE_PATH, { signal }),
  ])
  if (installedResult.status === 'rejected') throw installedResult.reason
  const store = storeResult.status === 'fulfilled' ? storeResult.value : null
  return mergeMissingPluginsPayload(installedResult.value, store)
}

export type MissingInstallErrorCode = 'failed' | 'unconfirmed'

function missingInstallError(message: string, code: MissingInstallErrorCode): Error {
  const error = new Error(message) as Error & { code: MissingInstallErrorCode }
  error.code = code
  return error
}

/**
 * 后台任务结局 → 抛给批量安装器的错误分类。
 *
 * `failed` 是服务端明确失败（可继续下一项）；`timeout` / `unknown`（后台仍在跑或
 * 进度读不到）归为 `unconfirmed`，批量安装应暂停后续项，提示用户刷新后继续。
 */
export function missingInstallSettledError(
  state: 'done' | 'failed' | 'timeout' | 'unknown',
  errorText?: string | null,
): { code: MissingInstallErrorCode; message: string } | null {
  if (state === 'done') return null
  if (state === 'failed') {
    return { code: 'failed', message: (errorText || '').trim() || t('插件安装未完成') }
  }
  return { code: 'unconfirmed', message: t('后台仍在安装，请稍后刷新列表确认') }
}

/** 是否属于「未确认 / 后台仍在进行」的安装错误（字面兼容旧错误消息）。 */
export function isUnconfirmedMissingInstallError(error: unknown): boolean {
  if (!error) return false
  const code = typeof error === 'object' ? (error as { code?: unknown }).code : undefined
  if (code === 'unconfirmed') return true
  const message = error instanceof Error ? error.message : String(error)
  return message.includes('后台仍在安装') || message.includes('未确认')
}

/** 安装一条缺失项。pack 走 `/api/plugins/install-from-release`；script 走 `/api/plugins/scripts/install`。 */
export async function installMissingPluginItem(
  item: PluginBatchItem,
  signal?: AbortSignal,
): Promise<void> {
  if (item.kind === 'pack') {
    if (!item.id) throw new Error(t('插件操作失败，请稍后重试'))
    await installProviderPlugin(item.id, signal)
    let settled
    try {
      settled = await waitForProviderOperation(item.id, signal)
    } catch (error) {
      if (isAbort(error)) throw error
      throw missingInstallError(t('结果尚未确认，请刷新插件状态后再操作'), 'unconfirmed')
    }
    const outcome = missingInstallSettledError(settled.state, settled.operation?.error)
    if (outcome) throw missingInstallError(outcome.message, outcome.code)
    return
  }
  if (item.kind === 'script') {
    const source = item.source || item.name
    if (!source) throw new Error(t('插件操作失败，请稍后重试'))
    const id = item.id && !item.id.startsWith('magpie:') && item.script ? item.id : undefined
    let operation
    try {
      operation = await installScriptPluginSource(
        { id, name: source, source, version: item.selector || '' },
        signal,
      )
    } catch (error) {
      if (isAbort(error)) throw error
      throw error
    }
    if (!operation) {
      throw missingInstallError(t('后台仍在安装，请稍后刷新列表确认'), 'unconfirmed')
    }
    let settled
    try {
      settled = await waitForScriptOperation(operation, signal)
    } catch (error) {
      if (isAbort(error)) throw error
      throw missingInstallError(t('结果尚未确认，请刷新插件状态后再操作'), 'unconfirmed')
    }
    const outcome = missingInstallSettledError(settled.state, settled.operation?.error)
    if (outcome) throw missingInstallError(outcome.message, outcome.code)
    return
  }
  throw new Error(t('插件操作失败，请稍后重试'))
}

/** 关联恢复：把隐藏账号的原始提供商 ID 绑定到本机已装脚本插件（桌面同一条接口）。 */
export async function bindScriptAlias(
  packageId: string,
  original: string,
  alias: string,
  signal?: AbortSignal,
): Promise<void> {
  const payload = await apiCall<unknown>('/api/plugins/scripts/change', {
    method: 'POST',
    body: { id: packageId, action: 'bind_alias', original, alias },
    signal,
  })
  const operation = isObject(payload) && isObject(payload.operation) ? payload.operation : null
  if (!operation) return
  const initial = {
    operationId: typeof operation.operationId === 'string' ? operation.operationId : undefined,
    startedAt: typeof operation.startedAt === 'number' ? operation.startedAt : 0,
    active: operation.active === true,
    action: typeof operation.action === 'string' ? operation.action : undefined,
    stage: typeof operation.stage === 'string' ? operation.stage : undefined,
    message: typeof operation.message === 'string' ? operation.message : undefined,
    error: typeof operation.error === 'string' && operation.error ? operation.error : null,
    target: operation.target && typeof operation.target === 'object'
      ? (operation.target as { id?: string | null; name?: string | null; source?: string | null; version?: string | null; enabled?: boolean | null; provider?: string | null })
      : null,
  }
  const settled = await waitForScriptOperation(initial, signal)
  if (settled.state === 'failed') {
    throw new Error(settled.operation?.error || t('插件操作失败，请稍后重试'))
  }
  if (settled.state !== 'done') {
    throw new Error(t('结果尚未确认，请刷新插件状态后再操作'))
  }
}

/** `POST /api/plugins/provider-alias` 成功响应（apiCall 已拆掉 `{success,data}` 信封）。 */
export type ProviderAliasResult = {
  from: string
  to: string
  provider: string
  moved: number
  accounts: string[]
  updatedAt: number | null
  targetKind: string | null
}

/**
 * 通用「关联恢复」：把旧 / 未知 provider id（`from`，如 `phanthycode-plugin`）下的全部账号
 * 重映射到某个**已安装插件**声明的 provider id（`to`，如 `phanthy`）。
 *
 * 请求体 `{ from, to, packageId? }`；`packageId` 给出时后端要求目标来自该插件包
 * （wasm 包 id 或 Magpie 脚本包 id）。写闸门与其它插件写接口相同（管理员会话 /
 * 本机壳会话 / admin Key）；`role=user` 只读 Key 与匿名请求 403，由 `apiCall` 抛出
 * 带服务端原文的 `ApiError`，界面侧用 `describePluginStoreError` 归族展示。
 * 失败（400）包括：目标不是已安装插件声明的 provider、`from` 下没有账号、目标下已有
 * 同身份账号（整批拒绝不改任何账号）。
 */
export async function bindProviderAlias(
  from: string,
  to: string,
  signal?: AbortSignal,
  packageId?: string,
): Promise<ProviderAliasResult> {
  const source = from.trim()
  const target = to.trim()
  const body: Loose = { from: source, to: target }
  const pkg = typeof packageId === 'string' ? packageId.trim() : ''
  if (pkg) body.packageId = pkg
  const payload = await apiCall<unknown>('/api/plugins/provider-alias', {
    method: 'POST',
    body,
    signal,
  })
  const data = isObject(payload) ? payload : {}
  const accounts = Array.isArray(data.accounts)
    ? data.accounts.filter((id): id is string => typeof id === 'string')
    : []
  const movedRaw = data.moved
  const moved =
    typeof movedRaw === 'number' && Number.isFinite(movedRaw) && movedRaw >= 0
      ? Math.floor(movedRaw)
      : accounts.length
  return {
    from: typeof data.from === 'string' ? data.from : source,
    to: typeof data.to === 'string' ? data.to : target,
    provider: typeof data.provider === 'string' ? data.provider : target,
    moved,
    accounts,
    updatedAt: typeof data.updatedAt === 'number' && Number.isFinite(data.updatedAt) ? data.updatedAt : null,
    targetKind: typeof data.targetKind === 'string' ? data.targetKind : null,
  }
}
