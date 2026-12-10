import { ApiError, apiCall, readPanelAuth } from './client'
import { t } from './i18n'

/**
 * S3 插件商店 —— 手机端数据层。
 *
 * ── 服务端契约（`feat/s3-store` 实现）────────────────────────────
 *   GET    /api/plugin-store/catalog        → { items: [...] }
 *   GET    /api/plugin-store/{id}           → 详情（含 readme / permissions）
 *   POST   /api/plugin-store/{id}/install   { version? } → { ok, installedVersion }
 *   POST   /api/plugin-store/{id}/update             → { ok, installedVersion }
 *   POST   /api/plugin-store/{id}/rollback           → { ok, installedVersion }
 *   DELETE /api/plugin-store/{id}                    → { ok }
 *
 * ── 为什么这里逐字段归一化 ──────────────────────────────────────
 * 商店后端还在并行开发，字段缺席、类型漂移（`installed` 给 0/1、`version` 给数字）都会
 * 直接炸渲染。这里把每条记录收成一个确定形状：缺的给默认值、类型不对的按默认处理，
 * 界面只吃归一化后的对象，不需要每处再判一次 undefined。
 *
 * ── 错误为什么按状态码归族 ──────────────────────────────────────
 * 四个状态码对应四件不同的事，用户要做的动作也不同：
 *   400 请求参数不被接受 —— 界面构造错了，刷新重来
 *   403 没有写权限       —— 缺面板会话或用了受限 Key，去登录（重试没用）
 *   404 插件不存在/下架  —— 目录过期，刷新列表
 *   409 状态已变化       —— 别人（或另一个端）先动了，刷新再操作
 * 统一成「插件操作失败」会把上面四种差别吃掉。文案键集中在 PLUGIN_STORE_ERROR_KEYS，
 * 渲染侧只需要 `describePluginStoreError(e).message`。
 */

/* ─── 类型 ─────────────────────────────────────────────── */

/** 一条权限声明。`id` 用作 React key，`label` 给人看，`detail` 是补充说明（可空）。 */
export type PluginPermission = {
  id: string
  label: string
  detail: string
}

/** 目录条目（归一化后）。`permissions` 在目录接口里没有契约保证，详情接口才有。 */
export type PluginStoreItem = {
  id: string
  name: string
  version: string
  summary: string
  installed: boolean
  installedVersion: string | null
  updateAvailable: boolean
  verified: boolean
  source: string
  permissions: PluginPermission[]
}

/** 详情 = 条目 + README。README 是 Markdown 原文，手机端按纯文本折叠展示。 */
export type PluginStoreDetail = PluginStoreItem & {
  readme: string
}

/** 安装 / 更新 / 回滚的返回。`ok` 为 false 时 `installedVersion` 保持原值。 */
export type PluginStoreActionResult = {
  ok: boolean
  installedVersion: string | null
}

export type PluginStoreErrorKind =
  | 'bad-request'
  | 'forbidden'
  | 'not-found'
  | 'conflict'
  | 'auth'
  | 'network'
  | 'unknown'

export type PluginStoreFailure = {
  kind: PluginStoreErrorKind
  /** 文案键（中文即键）。渲染侧通常直接用 `message`。 */
  messageKey: string
  /** 已翻译的标题文案。 */
  message: string
  /** 服务端原始消息，一行，不翻译。 */
  detail: string
  /** HTTP 状态码；网络层失败为 0。 */
  status: number
  /**
   * 这次失败是不是「再登录一次就能解决」：401 / 403 都属于这一类。
   * 界面据此显示「去登录」，而不是只甩一句「没有权限」。
   */
  needsLogin: boolean
}

/* ─── 会话可用性 ───────────────────────────────────────── */

/**
 * 插件商店的写操作（安装 / 更新 / 回滚 / 卸载）只认**面板会话**：
 * 网关侧写入口有自己的角色校验，只用 API Key 的手机端会被 403 挡下。
 * 所以界面在进入时读一次「有没有会话」，没有就把写按钮置灰并引导去登录。
 */
export function hasPanelSession(): boolean {
  return Boolean(readPanelAuth()?.access)
}

/* ─── 错误文案键 ───────────────────────────────────────── */

/**
 * 每种失败形态的文案键。对外暴露是为了让调用方（比如以后要区分展示的
 * toast / 内联提示）能拿到键本身，而不是只有一句翻译好的话。
 */
export const PLUGIN_STORE_ERROR_KEYS: Record<PluginStoreErrorKind, string> = {
  'bad-request': '插件商店无法接受这次请求，请刷新后重试',
  // 403 不再说「没有管理权限」：只用 Key 的手机端被挡下来时，那句话既不对
  // （Key 本身是有效的）也没给出路（要的是面板会话）。见 pluginStoreErrorText。
  forbidden: '需要管理员会话才能执行插件安装或更新，请用管理员账号登录',
  'not-found': '插件不存在或已下架，请刷新列表',
  conflict: '插件状态已变化，请刷新后重试',
  auth: '网关登录状态已失效，请重新登录',
  network: '无法连接网关，请检查服务器地址',
  unknown: '插件操作失败，请稍后重试',
}

/**
 * 文案键 → 已翻译文案。
 *
 * 这里每个 `t()` 都写字面量而不是 `t(PLUGIN_STORE_ERROR_KEYS[kind])`：i18n 扫描器
 * （`desktop-tauri/i18n/scan.mjs`）只认字面量首参，写成查表会让这几个键扫不到，
 * 在词典体检里变成孤儿键。表格里 forbidden 那一行与这里的默认分支必须同值。
 *
 * `detail` 只用来区分「受限 Key」和「会话缺失」：网关对受限 Key 的 403 原文是
 * 「受限 API Key 不能访问管理接口，请使用管理员会话登录」，两条路给用户的动作不同
 * （换一把 Key / 去登录），所以不能合并成一句「没有权限」。
 */
export function pluginStoreErrorText(kind: PluginStoreErrorKind, detail = ''): string {
  switch (kind) {
    case 'bad-request':
      return t('插件商店无法接受这次请求，请刷新后重试')
    case 'forbidden':
      return detail.includes('受限')
        ? t('这把 Key 是受限 Key，不能管理插件，请用管理员账号登录')
        : t('需要管理员会话才能执行插件安装或更新，请用管理员账号登录')
    case 'not-found':
      return t('插件不存在或已下架，请刷新列表')
    case 'conflict':
      return t('插件状态已变化，请刷新后重试')
    case 'auth':
      return t('网关登录状态已失效，请重新登录')
    case 'network':
      return t('无法连接网关，请检查服务器地址')
    default:
      return t('插件操作失败，请稍后重试')
  }
}

function kindOfStatus(status: number): PluginStoreErrorKind {
  switch (status) {
    case 400:
      return 'bad-request'
    case 401:
      return 'auth'
    case 403:
      return 'forbidden'
    case 404:
      return 'not-found'
    case 409:
      return 'conflict'
    case 0:
      return 'network'
    default:
      return 'unknown'
  }
}

/**
 * 把任意异常收成一条可展示的失败。
 *
 * `AbortError` 不在这里翻译成「失败」——调用方要靠它的类型判断是主动取消，
 * 原样抛回去，避免把取消画成红字。
 */
export function describePluginStoreError(error: unknown): PluginStoreFailure {
  if (error instanceof DOMException && error.name === 'AbortError') throw error
  const status = error instanceof ApiError ? error.status : 0
  const kind = kindOfStatus(status)
  const detail = error instanceof Error ? error.message.trim() : String(error || '').trim()
  return {
    kind,
    messageKey: PLUGIN_STORE_ERROR_KEYS[kind],
    message: pluginStoreErrorText(kind, detail),
    detail,
    status,
    // 401 是会话过期，403 是没有写权限（Key 不够 / 受限 Key）——两条都靠「去登录」解决。
    needsLogin: status === 401 || status === 403,
  }
}

/** 失败是否值得「重试」按钮：权限与登录问题重试没意义。 */
export function isRetriableFailure(failure: PluginStoreFailure | null): boolean {
  if (!failure) return false
  return failure.kind === 'network' || failure.kind === 'unknown' || failure.kind === 'not-found'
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

/** 布尔字段宽容处理：`true` / `"true"` / `1` / `"yes"` 都算真。 */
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

/**
 * 权限列表归一化。
 *
 * 后端可能给 `["读取账号列表", "发起网络请求"]`，也可能给
 * `[{ id, label, description }]`。两种都要能显示 —— 权限是安全相关的信息，
 * 因为形状对不上就整块不显示，等于把它藏起来。
 */
export function normalizePermissions(raw: unknown): PluginPermission[] {
  if (!Array.isArray(raw)) return []
  const out: PluginPermission[] = []
  const seen = new Set<string>()
  const push = (id: string, label: string, detail: string) => {
    const key = id || label
    if (!key || seen.has(key)) return
    seen.add(key)
    out.push({ id: key, label: label || key, detail })
  }
  for (const entry of raw) {
    if (typeof entry === 'string') {
      const label = entry.trim()
      if (label) push(label, label, '')
      continue
    }
    if (!isObject(entry)) continue
    const id = text(entry.id) || text(entry.key) || text(entry.scope) || text(entry.name)
    const label = text(entry.label) || text(entry.title) || text(entry.name) || id
    const detail = text(entry.description) || text(entry.detail) || text(entry.note)
    if (id || label) push(id, label, detail)
  }
  return out
}

/** 目录条目归一化；没有 id 的记录直接丢弃（没法点、没法装）。 */
export function normalizeStoreItem(raw: unknown): PluginStoreItem | null {
  if (!isObject(raw)) return null
  const id = text(raw.id) || text(raw.pluginId) || text(raw.slug)
  if (!id) return null
  const installedVersion = text(raw.installedVersion) || null
  return {
    id,
    name: text(raw.name) || text(raw.label) || id,
    version: text(raw.version) || '',
    summary: text(raw.summary) || text(raw.description) || '',
    installed: flag(raw.installed) || Boolean(installedVersion),
    installedVersion,
    updateAvailable: flag(raw.updateAvailable),
    verified: flag(raw.verified),
    source: text(raw.source) || text(raw.registry) || '',
    permissions: normalizePermissions(raw.permissions),
  }
}

/** 详情归一化：优先用 `readme`，退到 `readmeMarkdown` / `documentation`。 */
export function normalizeStoreDetail(raw: unknown): PluginStoreDetail | null {
  const base = normalizeStoreItem(raw)
  if (!base) return null
  const obj = raw as RawObject
  return {
    ...base,
    readme: text(obj.readme) || text(obj.readmeMarkdown) || text(obj.documentation),
  }
}

/** 目录响应 → 条目数组。多包一层 `{data:{items}}` 也认。 */
export function normalizeCatalog(raw: unknown): PluginStoreItem[] {
  const container = isObject(raw) && !Array.isArray(raw.items) && isObject(raw.data) ? raw.data : raw
  const list = Array.isArray(container)
    ? container
    : isObject(container) && Array.isArray(container.items)
      ? container.items
      : []
  const out: PluginStoreItem[] = []
  for (const entry of list) {
    const item = normalizeStoreItem(entry)
    if (item) out.push(item)
  }
  return out
}

function normalizeAction(raw: unknown, fallbackVersion: string | null): PluginStoreActionResult {
  if (!isObject(raw)) return { ok: true, installedVersion: fallbackVersion }
  return {
    ok: raw.ok === undefined ? true : flag(raw.ok),
    installedVersion: text(raw.installedVersion) || fallbackVersion,
  }
}

/**
 * `{ ok: false }` 配 HTTP 200 也是失败。
 *
 * 服务端把「拒绝」表达在 body 里时状态码还是 2xx，只看状态码会把失败画成成功，
 * 用户以为装上了、实际没装。统一在数据层抛出去，界面只处理异常这一条路。
 */
function ensureActionOk(result: PluginStoreActionResult): PluginStoreActionResult {
  if (!result.ok) throw new ApiError(t('插件操作失败，请稍后重试'), 500)
  return result
}

/* ─── 接口 ─────────────────────────────────────────────── */

const CATALOG_PATH = '/api/plugin-store/catalog'

function itemPath(id: string, suffix = ''): string {
  return `/api/plugin-store/${encodeURIComponent(id)}${suffix}`
}

/** 读目录。空数组是合法结果（没有任何可用插件），不是错误。 */
export async function fetchPluginCatalog(signal?: AbortSignal): Promise<PluginStoreItem[]> {
  const payload = await apiCall<unknown>(CATALOG_PATH, { signal })
  return normalizeCatalog(payload)
}

/** 读详情。README 与权限只在这里有。 */
export async function fetchPluginDetail(
  id: string,
  signal?: AbortSignal,
): Promise<PluginStoreDetail> {
  const payload = await apiCall<unknown>(itemPath(id), { signal })
  const detail = normalizeStoreDetail(payload)
  if (!detail) {
    throw new ApiError(t('插件详情格式无法识别'), 500)
  }
  return detail
}

/** 安装。`version` 留空表示装目录里的当前版本。 */
export async function installPlugin(
  id: string,
  version?: string,
): Promise<PluginStoreActionResult> {
  const body = version && version.trim() ? { version: version.trim() } : {}
  const payload = await apiCall<unknown>(itemPath(id, '/install'), { method: 'POST', body })
  return ensureActionOk(
    normalizeAction(payload, version && version.trim() ? version.trim() : null),
  )
}

/** 更新到目录里的最新版本。 */
export async function updatePlugin(id: string): Promise<PluginStoreActionResult> {
  const payload = await apiCall<unknown>(itemPath(id, '/update'), { method: 'POST', body: {} })
  return ensureActionOk(normalizeAction(payload, null))
}

/** 回滚到上一版本。 */
export async function rollbackPlugin(id: string): Promise<PluginStoreActionResult> {
  const payload = await apiCall<unknown>(itemPath(id, '/rollback'), { method: 'POST', body: {} })
  return ensureActionOk(normalizeAction(payload, null))
}

/** 卸载。`{ ok: false }` 同样按失败抛出，理由见 `ensureActionOk`。 */
export async function uninstallPlugin(id: string): Promise<{ ok: boolean }> {
  const payload = await apiCall<unknown>(itemPath(id), { method: 'DELETE' })
  const ok = isObject(payload) && payload.ok !== undefined ? flag(payload.ok) : true
  if (!ok) throw new ApiError(t('插件操作失败，请稍后重试'), 500)
  return { ok }
}
