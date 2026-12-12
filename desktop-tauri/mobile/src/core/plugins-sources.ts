import { apiCall } from './client'
import { t } from './i18n'
import { describePluginStoreError, type PluginStoreFailure } from './plugin-store'

/**
 * 自定义插件源（`/api/plugins/sources`）—— 手机端数据层。
 *
 * ── 桌面有什么、手机此前缺什么 ───────────────────────────────────
 * 桌面「插件页」能加 / 删 / 刷 / 启停**自定义插件源**（用户自己填一个
 * `index.json` 地址，网关按目录格式拉取），手机端此前只能看源里的条目
 * （`provider-plugins.ts` 把 `customSources[].plugins` 合并进目录），却完全
 * 管不了源本身 —— 装错源、源改名、源挂了，都得回桌面改。本模块补上写路径。
 *
 * ── 服务端契约（`api/plugin_third_party.rs` + `core/plugin_host/third_party/`）──
 *   GET    /api/plugins/sources           → { sources: [...], communityWasm: {...} }
 *   POST   /api/plugins/sources           { name, url }                       → { source, refreshError }
 *   PATCH  /api/plugins/sources           { id, name?, url?, enabled? }        → { source, refreshError }
 *   DELETE /api/plugins/sources           { id }                              → { removed, id }
 *   POST   /api/plugins/sources/refresh   { sourceId? } | { communityOnly? }
 *           → 单源：{ source, error }；全部：{ sources, communityWasm }
 *
 * 三个容易踩的点：
 *
 *   1. **DELETE 也带 JSON 正文**（服务端从 `payload["id"]` 取标识，路径里没有 id）。
 *      别改成 `/sources/{id}` —— 那条路由不存在。
 *   2. **写全走 POST / PATCH / DELETE**：网关 `http.rs::user_key_may_access` 只放行
 *      `GET /api/plugins*`，`role=user` 的 Key 一到写就 403。手机端的按钮置灰
 *      （`canWrite`）与这里给出的 403 文案必须说同一件事（换 admin Key 或去登录）。
 *   3. **加源会自动拉一次**：`add_source` 返回后服务端已经刷过一次，`refreshError`
 *      是那一次的失败原因 —— 它不是「添加失败」，源已经存进去了。界面要把这句
 *      分开说，否则用户会以为白填一遍。
 *
 * ── 归一化口径 ──────────────────────────────────────────────────
 * 字段直接对齐 `catalog.rs::custom_sources_snapshot_with_states()`：
 * `{ id, name, url, enabled, createdAt, checked, checking, checkedAt, error, reason, plugins[] }`。
 * 条目数取 `plugins.length`（未启用时服务端恒给空数组，所以「0 条」有两种含义，
 * 界面要靠 `enabled` 区分，不能一律写成「这个源是空的」）。
 */

/* ─── 类型 ─────────────────────────────────────────────── */

/** 一个自定义插件源（列表页只吃这个形状）。 */
export type PluginSource = {
  id: string
  name: string
  /** 服务端已规范化过的目录地址（`https://…`）。 */
  url: string
  enabled: boolean
  /** 目录条目数（`plugins.length`）；`enabled=false` 时服务端恒给 0。 */
  entryCount: number
  /** 历史上成功拉过（`checked`）。 */
  checked: boolean
  /** 此刻正在拉（`checking`）。 */
  checking: boolean
  /** 最近一次成功拉取的时间戳（毫秒，0 = 从没成功过）。 */
  checkedAt: number
  /** 这个源当前处于失败态（`error`）；`reason` 是服务端原文。 */
  error: boolean
  reason: string
  createdAt: number
}

/** 写动作 —— 失败文案要能说清是哪一个（加 / 改 / 删 / 刷）。 */
export type PluginSourceAction = 'add' | 'update' | 'delete' | 'refresh'

/** 加 / 改一次的返回：源本身 + 服务端顺带刷新那一次的失败原因（可空）。 */
export type PluginSourceChange = {
  source: PluginSource | null
  /** 服务端 `refreshError` / `error`，空串表示刷新也成功了。 */
  refreshError: string
}

/* ─── 归一化 ───────────────────────────────────────────── */

type RawObject = Record<string, unknown>

function isObject(value: unknown): value is RawObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return ''
}

function flag(value: unknown): boolean {
  if (value === true) return true
  if (value === false || value === undefined || value === null) return false
  if (typeof value === 'number') return value !== 0
  if (typeof value === 'string') {
    const lowered = value.trim().toLowerCase()
    return lowered === 'true' || lowered === '1' || lowered === 'yes'
  }
  return false
}

/** 时间戳：服务端给毫秒；见到秒级（<1e11）也收，统一成毫秒给 `formatRelativeTime`。 */
function stamp(value: unknown): number {
  const raw = typeof value === 'number' ? value : Number(text(value))
  if (!Number.isFinite(raw) || raw <= 0) return 0
  return raw < 1e11 ? raw * 1000 : raw
}

/** 单条源。没有 `id` 的记录直接丢掉 —— 没有 id 既删不掉也刷不了。 */
export function normalizePluginSource(raw: unknown): PluginSource | null {
  if (!isObject(raw)) return null
  const id = text(raw.id)
  if (!id) return null
  const plugins = Array.isArray(raw.plugins) ? raw.plugins : []
  return {
    id,
    name: text(raw.name) || id,
    url: text(raw.url),
    enabled: flag(raw.enabled),
    entryCount: plugins.length,
    checked: flag(raw.checked),
    checking: flag(raw.checking),
    checkedAt: stamp(raw.checkedAt),
    error: flag(raw.error),
    reason: text(raw.reason),
    createdAt: stamp(raw.createdAt),
  }
}

/** 列表响应 → 源数组。空数组是合法结果（用户一个源都没加过）。 */
export function normalizePluginSources(raw: unknown): PluginSource[] {
  const container = isObject(raw) ? raw : {}
  const list = Array.isArray(container.sources) ? container.sources : []
  const out: PluginSource[] = []
  for (const entry of list) {
    const item = normalizePluginSource(entry)
    if (item) out.push(item)
  }
  return out
}

/* ─── 错误文案 ─────────────────────────────────────────── */

/** 服务端原文压成一行摘要（红条标题用），全文仍留在 `failure.detail`。 */
const REASON_LIMIT = 96

function reasonOf(detail: string): string {
  const line = detail.split(/[\r\n]+/).map(part => part.trim()).find(Boolean) ?? ''
  return line.length > REASON_LIMIT ? `${line.slice(0, REASON_LIMIT)}…` : line
}

/**
 * 插件源写动作的失败 → 红条文案。
 *
 * 与 `provider-plugins.ts::describeProviderActionError` 同一条思路：鉴权 / 能力
 * 令牌 / 403 / 404 这几族原样返回（它们本身已经说清了下一步 —— 换 Key 或去登录），
 * 其余（网关把「地址不是公网 https」「名称重复」也报 400）换成
 * 「添加插件源失败：<原因>」。不套这一层的话，用户看到的是通用 4xx 文案，
 * 而真正能改的东西（URL 拼错、源名重复）只在详情那一行里。
 */
export function describePluginSourceError(error: unknown, action: PluginSourceAction): PluginStoreFailure {
  const failure = describePluginStoreError(error)
  if (
    failure.kind === 'auth' ||
    failure.kind === 'capability' ||
    failure.kind === 'forbidden' ||
    failure.kind === 'not-found' ||
    failure.kind === 'network' ||
    !failure.detail
  ) {
    return failure
  }
  const reason = reasonOf(failure.detail)
  switch (action) {
    case 'add':
      return {
        ...failure,
        kind: 'action-failed',
        messageKey: '添加插件源失败：{reason}',
        message: t('添加插件源失败：{reason}', { reason }),
      }
    case 'update':
      return {
        ...failure,
        kind: 'action-failed',
        messageKey: '更新插件源失败：{reason}',
        message: t('更新插件源失败：{reason}', { reason }),
      }
    case 'delete':
      return {
        ...failure,
        kind: 'action-failed',
        messageKey: '删除插件源失败：{reason}',
        message: t('删除插件源失败：{reason}', { reason }),
      }
    default:
      return {
        ...failure,
        kind: 'action-failed',
        messageKey: '刷新插件源失败：{reason}',
        message: t('刷新插件源失败：{reason}', { reason }),
      }
  }
}

/* ─── 接口 ─────────────────────────────────────────────── */

const SOURCES_PATH = '/api/plugins/sources'
const REFRESH_PATH = '/api/plugins/sources/refresh'

/**
 * 读全部自定义源。
 *
 * ── 为什么是 `quiet` ────────────────────────────────────────────
 * 安全侧把 `role=user` 的读豁免收窄成显式路径表后，`GET /api/plugins/sources`
 * **不在**表里（源列表含用户自填的 URL，不该给只读 Key 看），只读身份一律 403。
 * 不 quiet 的话，`client.ts` 的 403 `management_access_denied` 拦截会直接把整个
 * 界面顶成整页登录门禁 —— 用户只是想看一眼「插件源」这一屏，结果商店被关掉、
 * 眼前只剩登录页。这里 quiet 掉，让这一页自己画「需要管理员」的锁定态（含登录
 * 入口），与商店里其它写按钮同一条引导。401 同理：锁定态里已经有「登录」按钮。
 */
export async function fetchPluginSources(signal?: AbortSignal): Promise<PluginSource[]> {
  const payload = await apiCall<unknown>(SOURCES_PATH, { signal, quiet: true })
  return normalizePluginSources(payload)
}

/** 从返回里取「顺带刷新」的失败原因：`refreshError`（写）与 `error`（刷）两个键都认。 */
function refreshErrorOf(payload: unknown): string {
  if (!isObject(payload)) return ''
  return text(payload.refreshError) || text(payload.error)
}

/** 加一个源。服务端存完会立刻拉一次，`refreshError` 是那一次的结果（源已存下）。 */
export async function addPluginSource(
  name: string,
  url: string,
  signal?: AbortSignal,
): Promise<PluginSourceChange> {
  const payload = await apiCall<unknown>(SOURCES_PATH, {
    method: 'POST',
    body: { name, url },
    signal,
  })
  const container = isObject(payload) ? payload : {}
  return {
    source: normalizePluginSource(container.source),
    refreshError: refreshErrorOf(payload),
  }
}

/** 改名 / 改地址 / 启停。只传要改的字段。 */
export async function updatePluginSource(
  id: string,
  patch: { name?: string; url?: string; enabled?: boolean },
  signal?: AbortSignal,
): Promise<PluginSourceChange> {
  const payload = await apiCall<unknown>(SOURCES_PATH, {
    method: 'PATCH',
    body: { id, ...patch },
    signal,
  })
  const container = isObject(payload) ? payload : {}
  return {
    source: normalizePluginSource(container.source),
    refreshError: refreshErrorOf(payload),
  }
}

/** 删一个源。服务端同时清掉它的目录快照（`custom_source_key`）。 */
export async function deletePluginSource(id: string, signal?: AbortSignal): Promise<void> {
  await apiCall<unknown>(SOURCES_PATH, { method: 'DELETE', body: { id }, signal })
}

/** 刷一个源。`error` 是这一次拉的失败原因（源本身还在）。 */
export async function refreshPluginSource(
  id: string,
  signal?: AbortSignal,
): Promise<PluginSourceChange> {
  const payload = await apiCall<unknown>(REFRESH_PATH, {
    method: 'POST',
    body: { sourceId: id },
    signal,
  })
  const container = isObject(payload) ? payload : {}
  return {
    source: normalizePluginSource(container.source),
    refreshError: refreshErrorOf(payload),
  }
}

/** 刷全部源（`refresh_all`）。返回刷新后的完整列表。 */
export async function refreshAllPluginSources(signal?: AbortSignal): Promise<PluginSource[]> {
  const payload = await apiCall<unknown>(REFRESH_PATH, { method: 'POST', body: {}, signal })
  return normalizePluginSources(payload)
}
