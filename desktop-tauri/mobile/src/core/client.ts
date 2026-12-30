import {
  activeEntryPath,
  activeServerId,
  apiBase,
  clearServerAuth,
  isPackaged,
  listServers,
  managementSessionGeneration,
  normalizeBase,
  notifyManagementSessionChanged,
  readServerAuth,
  readServerKey,
  serverIdentity,
  storeServerAuth,
  storeServerKey,
  type PanelAuth,
} from './servers'
import { markNetworkFailure, markNetworkSuccess } from './network'

export type PanelStatus = {
  registered?: boolean
  captchaEnabled?: boolean
  captchaProvider?: 'altcha' | 'turnstile' | string | null
  turnstileSiteKey?: string | null
  captchaError?: string | null
  oauth?: {
    google?: boolean
    github?: boolean
    oidc?: boolean
    oidcName?: string
  } | null
}

export class ApiError extends Error {
  status: number
  type: string
  constructor(message: string, status: number, type = '') {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.type = type
  }
}

export function url(path: string, baseOverride?: string): string {
  if (baseOverride) {
    const target = normalizeBase(baseOverride)
    if (!isPackaged()) {
      if (typeof location === 'undefined' || target !== normalizeBase(location.origin)) {
        throw new ApiError('授权任务只能提交到当前网页所属网关', 0)
      }
    } else if (target !== normalizeBase(apiBase()) && !listServers().some(item => normalizeBase(item.base) === target)) {
      throw new ApiError('授权任务只能提交到已保存的网关', 0)
    }
    return `${baseOverride.replace(/\/$/, '')}${path}`
  }
  if (!isPackaged()) return path
  const base = apiBase()
  if (!base) throw new ApiError('还没有配置服务器地址', 0)
  return `${base}${path}`
}

export function resolveUrl(path: string): string {
  return url(path)
}

export function authHeaders(extra?: Record<string, string>): Record<string, string> {
  return buildHeaders(extra)
}

export function refreshPanelAuth(): Promise<boolean> {
  return tryRefresh()
}

export function refreshPanelAuthIfExpiring(): Promise<void> {
  return ensureFreshSession()
}

export function readApiKey(): string {
  return readServerKey(activeServerId())
}

export function storeApiKey(value: string): void {
  storeServerKey(activeServerId(), value)
}

/**
 * A2A-MODEL-TEST-KEY-FIX：`/api/models/test`（测试 / 指纹）服务端只认网关 Key，不认
 * 面板会话。`buildHeaders` 在没有任何网关 Key 时会回落到 `Authorization: Bearer
 * <面板 access>` —— 对普通管理接口没问题，但模型测试接口会把这个面板 token 当 Key
 * 校验，返回 `invalid_api_key`，界面误报「所选 API Key 已失效」。
 *
 * 所以测试/指纹这类「模型端点」请求在没有显式 apiKey、也没有已存网关 Key 时，
 * 仍然照常发（由调用方决定怎么提示），但**不把面板 token 放进 Authorization/x-panel-token**，
 * 避免服务端把面板会话误当 Key。
 */
function isModelTestPath(path: string): boolean {
  return path === '/api/models/test' || path.startsWith('/api/models/test?')
}

export function readPanelAuth(): PanelAuth | null {
  return readServerAuth(activeServerId())
}

export function storePanelTokens(access: string, refresh: string, expiresIn?: number): void {
  storeServerAuth(activeServerId(), access, refresh, expiresIn)
}

export function clearPanelAuth(): void {
  clearServerAuth(activeServerId())
}

export function hasStoredCredential(): boolean {
  const auth = readPanelAuth()
  return Boolean(readApiKey() || auth?.access)
}

/**
 * 本机有没有**管理面板会话**（登录 / 注册返回的 access token）。
 *
 * 与 `hasStoredCredential()` 的区别：网关 Key 只能证明「能调模型」，管理接口
 * （`/api/profiles` 的写路径）要的是会话或 `role=admin` 的 Key。首装向导要判的
 * 正是「现在能不能直接建档」，而不是「有没有任何凭据」—— 拿 user Key 时前者为
 * 假，后者为真，混用会得到一次 403。
 */
export function hasPanelSession(): boolean {
  return Boolean(readPanelAuth()?.access)
}

export type CookieSessionProbe = 'authenticated' | 'unauthenticated' | 'unavailable'

/** 普通浏览器 Cookie 会话由服务端判定；区分未登录/失效和网络故障，不把离线当成登出。 */
export async function hasCookieSession(signal?: AbortSignal): Promise<CookieSessionProbe> {
  if (isPackaged()) return 'unauthenticated'
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 10_000)
  const onAbort = () => controller.abort()
  signal?.addEventListener('abort', onAbort, { once: true })
  try {
    const headers = buildHeaders()
    const response = await fetch(url('/api/session?accounts=index'), { headers, signal: controller.signal })
    if (response.status === 401 || response.status === 403) return 'unauthenticated'
    if (!response.ok) return 'unavailable'
    const payload = await response.json().catch(() => null) as { success?: boolean; data?: unknown } | null
    if (!payload) return 'unavailable'
    if (payload.success === false) return 'unauthenticated'
    return payload.data ? 'authenticated' : 'unavailable'
  } catch {
    return signal?.aborted ? 'unauthenticated' : 'unavailable'
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}

let onAuthLost: ((mode: 'login' | 'key') => void) | null = null
export function setAuthLostHandler(handler: ((mode: 'login' | 'key') => void) | null): void {
  onAuthLost = handler
}

/**
 * 本机网关的能力令牌（A2A-PLATFORM S-14）。
 *
 * 只在 iOS 内嵌形态有值：宿主（`AppDelegate.swift` 的 `LocalGatewayCapability`）
 * 在 documentStart 把网关进程内存里那枚令牌写进 `window.__A2A_CAPABILITY__`。
 * **不读也不写 localStorage，不进日志** —— 它和 API Key 同级，写出去就等于泄漏。
 *
 * 桌面壳 / Android / 网页上恒为空串：那几个形态的网关不要求这个头
 * （开关是 server crate `http.rs` 的 `AGENT2API_LOCAL_CAPABILITY_REQUIRED`，
 * 只有 iOS native 侧会设）。
 */
function localCapability(): string {
  if (typeof window === 'undefined') return ''
  const value = (window as Window & { __A2A_CAPABILITY__?: unknown }).__A2A_CAPABILITY__
  return typeof value === 'string' ? value : ''
}

/**
 * 当前服务器地址是不是回环。
 *
 * 令牌只对**本机**网关有意义：手机端「添加服务器」里那台局域网网关是另一个
 * 进程、另一枚令牌（它根本不要求这个头），把本机的令牌发给它只是白送凭据。
 */
function isLoopbackTarget(): boolean {
  const base = apiBase()
  if (!base) return false
  try {
    const host = new URL(base).hostname
    return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]'
  } catch {
    return false
  }
}

function buildHeaders(extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json', ...extra }
  const entryPath = activeEntryPath()
  if (entryPath) headers['x-panel-entry'] = entryPath
  const apiKey = readApiKey()
  if (apiKey) headers['x-api-key'] = apiKey
  const auth = readPanelAuth()
  if (auth?.access) {
    headers['x-panel-token'] = auth.access
    headers.Authorization = `Bearer ${auth.access}`
  }
  // A2A-PLATFORM S-14：iOS 内嵌网关的「无 Key + 回环」那一档不再无条件放行，
  // 额外要求这枚只有 App 自己拿得到的令牌（服务端常量时间比较）。
  const capability = isLoopbackTarget() ? localCapability() : ''
  if (capability) headers['x-a2a-capability'] = capability
  return headers
}

function isLoopbackBase(base: string): boolean {
  try {
    const host = new URL(base).hostname
    return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]'
  } catch { return false }
}

/** A2A-AUTH-FIX：为固定原网关请求读取该网关自己的凭据，不发送当前活动网关的令牌。 */
export function buildPinnedHeaders(gatewayBase: string, extra?: Record<string, string>): Record<string, string> {
  // Web 的 activeServerId 固定为 origin，listServers 没有该条目；同源 Cookie/回退 body 令牌必须沿用普通请求头。
  if (!isPackaged() && typeof location !== 'undefined' && normalizeBase(gatewayBase) === normalizeBase(location.origin)) {
    return buildHeaders(extra)
  }
  const headers: Record<string, string> = { Accept: 'application/json', ...extra }
  const targetBase = gatewayBase.replace(/\/$/, '')
  const target = listServers().find(s => normalizeBase(s.base) === normalizeBase(targetBase))
  if (target) {
    const key = readServerKey(target.id)
    const auth = readServerAuth(target.id)
    if (key) headers['x-api-key'] = key
    if (auth?.access) {
      headers['x-panel-token'] = auth.access
      headers.Authorization = `Bearer ${auth.access}`
    }
  }
  // A2A-PLATFORM S-14：原生 App 的 iOS 本机回环网关需要宿主注入的能力令牌；仅发往回环目标。
  const capability = isPackaged() && isLoopbackBase(targetBase) && new URL(targetBase).port === '3065' ? localCapability() : ''
  if (capability) headers['x-a2a-capability'] = capability
  return headers
}

const refreshInFlight = new Map<string, Promise<boolean>>()

function requireCurrentServer(identity: string): void {
  if (serverIdentity() !== identity) throw new DOMException('服务器已切换', 'AbortError')
}

async function tryRefresh(): Promise<boolean> {
  const identity = serverIdentity()
  const pending = refreshInFlight.get(identity)
  if (pending) return pending
  const request = doRefresh(identity).finally(() => refreshInFlight.delete(identity))
  refreshInFlight.set(identity, request)
  return request
}

async function doRefresh(identity: string): Promise<boolean> {
  const serverId = activeServerId()
  const auth = readServerAuth(serverId)
  const headers = buildHeaders({ 'Content-Type': 'application/json' })
  if (auth?.refresh) {
    headers['x-panel-refresh'] = auth.refresh
    headers['x-panel-auth-mode'] = 'body'
  }
  try {
    const response = await fetch(url('/api/panel/refresh'), {
      method: 'POST',
      headers,
      body: '{}',
    })
    if (!response.ok) return false
    const payload = (await response.json().catch(() => null)) as
      | { data?: { accessToken?: string; refreshToken?: string; expiresIn?: number } }
      | null
    if (serverIdentity() !== identity) return false
    const data = payload?.data
    if (data?.accessToken && data?.refreshToken) {
      storeServerAuth(serverId, data.accessToken, data.refreshToken, data.expiresIn)
    } else if (!isPackaged()) {
      notifyManagementSessionChanged(serverId)
    } else {
      return false
    }
    return true
  } catch {
    return false
  }
}

/** 固定旧网关的 body-token 续期：只读写目标服务器，绝不刷新或覆盖当前活动服务器的会话。 */
async function tryRefreshPinned(gatewayBase: string): Promise<boolean> {
  if (!isPackaged() || typeof location === 'undefined' && !gatewayBase) return false
  const base = gatewayBase.replace(/\/$/, '')
  const target = listServers().find(item => normalizeBase(item.base) === normalizeBase(base))
  if (!target) return false
  const auth = readServerAuth(target.id)
  const refreshToken = auth?.refresh || ''
  if (!refreshToken) return false
  const pendingKey = `pinned:${target.id}`
  const pending = refreshInFlight.get(pendingKey)
  if (pending) return pending
  const request = (async () => {
    try {
      const headers = buildPinnedHeaders(base, { 'Content-Type': 'application/json' })
      headers['x-panel-refresh'] = refreshToken
      headers['x-panel-auth-mode'] = 'body'
      const response = await fetch(url('/api/panel/refresh', base), { method: 'POST', headers, body: '{}' })
      if (!response.ok) return false
      const payload = await response.json().catch(() => null) as { data?: { accessToken?: string; refreshToken?: string; expiresIn?: number } } | null
      const data = payload?.data
      if (!data?.accessToken || !data?.refreshToken) return false
      storeServerAuth(target.id, data.accessToken, data.refreshToken, data.expiresIn)
      return true
    } catch { return false }
  })().finally(() => refreshInFlight.delete(pendingKey))
  refreshInFlight.set(pendingKey, request)
  return request
}

async function ensureFreshPinnedSession(gatewayBase: string): Promise<void> {
  const target = listServers().find(item => normalizeBase(item.base) === normalizeBase(gatewayBase))
  if (!target) return
  const auth = readServerAuth(target.id)
  const expiresAt = Number(auth?.expiresAt)
  if (!Number.isFinite(expiresAt) || expiresAt <= 0 || Date.now() < expiresAt - REFRESH_AHEAD_MS) return
  await tryRefreshPinned(gatewayBase)
}

const REFRESH_AHEAD_MS = 2 * 60 * 1000

async function ensureFreshSession(): Promise<void> {
  const auth = readPanelAuth()
  const expiresAt = Number(auth?.expiresAt)
  if (!Number.isFinite(expiresAt) || expiresAt <= 0) return
  if (Date.now() < expiresAt - REFRESH_AHEAD_MS) return
  await tryRefresh()
}

export type RequestInitLite = {
  /** A2A-AUTH-FIX：登录任务绑定目标网关，不因活动服务器切换而改投。 */
  gatewayBase?: string
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  body?: unknown
  quiet?: boolean
  noAuthReplay?: boolean
  suppressNetworkError?: boolean
  signal?: AbortSignal
  apiKey?: string
}

export function apiCall<T = unknown>(path: string, init: RequestInitLite = {}): Promise<T> {
  return requestApi<T>(path, init, serverIdentity(), true)
}

async function requestApi<T>(
  path: string,
  init: RequestInitLite,
  identity: string,
  retry: boolean,
): Promise<T> {
  const pinned = Boolean(init.gatewayBase)
  if (!pinned) requireCurrentServer(identity)
  if (init.signal?.aborted) throw new DOMException('请求已取消', 'AbortError')
  const method = init.method || 'GET'
  const noAuthReplay =
    init.noAuthReplay === true ||
    (method === 'POST' &&
      (path === '/api/session/login/start' ||
        path === '/api/session/login/callback' ||
        path === '/api/session/login/interaction' ||
        path === '/api/accounts/refresh' ||
        path === '/api/accounts/refresh-expiring' ||
        path === '/api/accounts/checkin' ||
        path === '/api/checkin-activity'))

  const management = managementSessionGeneration()
  // 固定旧网关的任务不刷新当前活动服务器的会话，避免串用/覆盖令牌。
  if (!pinned) await ensureFreshSession()
  if (pinned && init.gatewayBase) await ensureFreshPinnedSession(init.gatewayBase)
  if (!pinned) requireCurrentServer(identity)
  if (!pinned && noAuthReplay && managementSessionGeneration() !== management) {
    throw new ApiError('管理会话已变化，请重新操作', 401, 'panel_login_required')
  }
  if (init.signal?.aborted) throw new DOMException('请求已取消', 'AbortError')
  const headers = pinned ? buildPinnedHeaders(init.gatewayBase!, init.apiKey !== undefined ? {} : undefined) : buildHeaders()
  if (init.apiKey !== undefined) {
    headers['x-api-key'] = init.apiKey
    headers.Authorization = `Bearer ${init.apiKey}`
  } else if (isModelTestPath(path) && !headers['x-api-key']) {
    // 没有网关 Key 时不把面板会话当模型 Key 送出去（服务端会判 invalid_api_key）。
    delete headers.Authorization
    delete headers['x-panel-token']
  }
  const requestInit: RequestInit = { method, headers, signal: init.signal }
  if (init.body !== undefined || method !== 'GET') {
    headers['Content-Type'] = 'application/json'
    requestInit.body = JSON.stringify(init.body ?? {})
  }

  let response: Response
  try {
    response = await fetch(url(path, init.gatewayBase), requestInit)
  } catch (error) {
    if (!pinned) requireCurrentServer(identity)
    if (init.signal?.aborted || (error instanceof DOMException && error.name === 'AbortError')) {
      throw error
    }
    const netMsg = `无法连接网关：${error instanceof Error ? error.message : String(error)}`
    if (!pinned && !init.suppressNetworkError) markNetworkFailure(netMsg, identity)
    throw new ApiError(netMsg, 0)
  }

  const text = await response.text()
  if (!pinned) requireCurrentServer(identity)
  if (isGatewayProxyError(response.status, text)) {
    const proxyMsg = `网关服务暂不可用（HTTP ${response.status}）`
    if (!pinned && !init.suppressNetworkError) markNetworkFailure(proxyMsg, identity)
    throw new ApiError(proxyMsg, response.status)
  }
  let payload: unknown = null
  try {
    payload = text ? JSON.parse(text) : null
  } catch {
    if (response.status === 404 && path.startsWith('/api/panel/')) {
      const hasEntry = Boolean(activeEntryPath())
      throw new ApiError(
        hasEntry
          ? '管理入口返回 404，请核对服务器的安全入口路径是否正确（区分大小写）'
          : '管理入口返回 404；若服务器已启用登录安全入口，请在服务器设置中填写安全入口路径',
        404,
      )
    }
    throw new ApiError(text.trim() || `网关返回了空响应（HTTP ${response.status}）`, response.status)
  }
  if (!pinned) markNetworkSuccess(identity)

  if (response.status === 401 && !init.quiet && pinned && init.gatewayBase && readErrorType(payload) === 'panel_login_required' && retry) {
    const refreshed = await tryRefreshPinned(init.gatewayBase)
    if (refreshed) return requestApi<T>(path, init, identity, false)
  }
  if (response.status === 401 && !init.quiet && !pinned) {
    const type = readErrorType(payload)
    if (type === CAPABILITY_REQUIRED_TYPE || isCapabilityPayload(payload)) {
      // 能力令牌缺失是**本机宿主与网关之间**的事（`http.rs::capability_denied_response`）：
      // 令牌由宿主在 documentStart 写进 `window.__A2A_CAPABILITY__`，登录页既拿不到也补不上。
      // 所以这里既不 `clearPanelAuth()` 也不 `onAuthLost()` —— 那会把人送进登录页，
      // 登录一遍回来仍是 401，看起来像「登录彻底坏了」。文案交给调用方（商店等）去说，
      // 用户该做的是重启本机网关 / App。
    } else if (type === 'panel_login_required') {
      const refreshed = retry && (await tryRefresh())
      requireCurrentServer(identity)
      if (refreshed && !noAuthReplay) return requestApi<T>(path, init, identity, false)
      if (!refreshed) {
        clearPanelAuth()
        onAuthLost?.('login')
      }
    } else if (type === 'invalid_api_key' && init.apiKey === undefined) {
      // A2A-MODEL-TEST-KEY-FIX：模型测试/指纹走的是「没传 Key」时的兜底路径，绝不是
      // 用户的登录 Key 失效 —— 不触发整页 authLost('key') 门禁，只把错误抛给调用方。
      if (!isModelTestPath(path)) onAuthLost?.('key')
    } else if (type === 'model_test_key_required') {
      // 新服务端把「面板会话被当 Key」单独归类：原样把可读文案抛给弹窗，不做门禁。
      // （不带 onAuthLost，避免把一次测试失败升级成整页登录/Key 丢失）
    }
  }

  /**
   * 403 `management_access_denied`：拿 `role=user` 的 Key 去调管理面写接口。
   *
   * 服务端（`http.rs` 的 `require_api_key`）只有在「没有管理面板会话」且
   * 「Key 不是 admin」时才回这一条，把 `/api/*` 的写操作挡在门外 —— 而
   * `/api/profiles` 读与 `/api/plugin-store/*` 读是白名单，不会落到这里。
   *
   * 以前这条 403 会被当成普通失败往外抛，界面显示服务端那句
   * 「该 API Key 是只读角色（role=user）……」，用户看到的是「操作失败」，
   * 不知道该做什么 —— 其实下一步很清楚：**去登录**（登录后同一个操作就能成）。
   * 所以没有面板会话时直接转成「引导登录」的整页门禁，而不是一条错误提示。
   *
   * 两个边界：
   *   · `quiet` 的请求不升级（与上面 401 同一口径）——那类请求的注释就写着
   *     「这条读失败不该把界面顶成硬门禁」，`refreshProfiles` 正靠它；
   *   · 已经有面板会话时不动：那说明是 Key 本身的角色不够（会话没生效或已过期
   *     但还没被 401 发现），把人再送去登录只会绕回同一页。
   */
  if (response.status === 403 && !init.quiet && !pinned && readErrorCode(payload) === 'management_access_denied') {
    if (!hasPanelSession()) onAuthLost?.('login')
  }

  const envelope = payload as { success?: boolean; data?: unknown; error?: unknown } | null
  const ok = response.status >= 200 && response.status < 300
  const failed = envelope?.success === false
  if (!ok || failed) {
    throw new ApiError(
      errorMessage(envelope?.error, response.status),
      response.status,
      readErrorType(payload),
    )
  }
  return (envelope && 'data' in envelope ? envelope.data : envelope) as T
}

/**
 * 401 的第二类：**本机能力令牌缺失 / 不符**。
 *
 * `http.rs::capability_denied_response` 把类型钉成这个字面量，状态 401
 * （`/api/panel/setup` 那条路线是 403，靠正文识别）。它与「会话过期」只共享
 * 状态码，处理方式相反：令牌由宿主写进页面，登录补不上，只能重启本机网关 / App。
 * 因此全局 401 拦截必须把它排除在 `onAuthLost` 之外（见 `requestApi`）。
 * `core/plugin-store.ts` 也读这个常量，别在两处各写一个字面量。
 */
export const CAPABILITY_REQUIRED_TYPE = 'capability_required'

/** 正文里像不像能力令牌问题（老服务端没给 type、或给的是字符串 error 时兜底）。 */
function isCapabilityPayload(payload: unknown): boolean {
  const error = (payload as { error?: unknown } | null)?.error
  const message =
    typeof error === 'string'
      ? error
      : error && typeof error === 'object' && typeof (error as { message?: unknown }).message === 'string'
        ? (error as { message: string }).message
        : ''
  if (!message) return false
  const lowered = message.toLowerCase()
  return lowered.includes(CAPABILITY_REQUIRED_TYPE) || lowered.includes('capability') || message.includes('能力令牌')
}

function readErrorType(payload: unknown): string {
  const error = (payload as { error?: unknown } | null)?.error
  if (error && typeof error === 'object' && 'type' in error) {
    const type = (error as { type?: unknown }).type
    return typeof type === 'string' ? type : ''
  }
  return ''
}

/**
 * 读 `error.code`（服务端 `GatewayError::with_code(...)` 写的那一格）。
 *
 * 与 `error.type` 是两套东西：`type` 是按状态码分的大类
 * （`errors.rs` 的 `error_type()`：401 → `authentication_error`、
 * 其它 4xx → `invalid_request_error`），`code` 才是这一条的具体原因。
 * `management_access_denied` 只出现在 `code` 里，按 `type` 判会永远判不到。
 */
function readErrorCode(payload: unknown): string {
  const error = (payload as { error?: unknown } | null)?.error
  if (error && typeof error === 'object' && 'code' in error) {
    const code = (error as { code?: unknown }).code
    return typeof code === 'string' ? code : ''
  }
  return ''
}

/**
 * raw fetch（二进制 / multipart / 文本）与 `apiCall` 统一的 401/403 收口。
 * 会话续期失败或只读 Key 触发管理面拒绝时，与全局请求同一出口：
 * 清面板会话并交给 `onAuthLost` 引导登录 / 处理 Key 丢失。
 */
export function handleRawAuthFailure(status: number, payload: unknown): void {
  if (status === 401) {
    const type = readErrorType(payload)
    if (type === CAPABILITY_REQUIRED_TYPE || isCapabilityPayload(payload)) return
    if (type === 'panel_login_required') {
      clearPanelAuth()
      onAuthLost?.('login')
    } else if (type === 'invalid_api_key') {
      onAuthLost?.('key')
    }
  } else if (status === 403 && readErrorCode(payload) === 'management_access_denied') {
    if (!hasPanelSession()) onAuthLost?.('login')
  }
}

function errorMessage(error: unknown, status: number): string {
  if (typeof error === 'string' && error) return error
  if (error && typeof error === 'object') {
    const message = (error as { message?: unknown }).message
    if (typeof message === 'string' && message) return message
  }
  return `HTTP ${status}`
}

function isGatewayProxyError(status: number, text: string): boolean {
  if (status !== 502 && status !== 503 && status !== 504) return false
  if (!text.trim()) return true
  try {
    JSON.parse(text)
    return false
  } catch {
    return true
  }
}

export async function ping(): Promise<boolean> {
  const identity = serverIdentity()
  try {
    const response = await fetch(url('/health'), { headers: { Accept: 'application/json' } })
    if (response.ok) {
      markNetworkSuccess(identity)
      return true
    }
    markNetworkFailure(`HTTP ${response.status}`, identity)
    return false
  } catch (error) {
    markNetworkFailure(error instanceof Error ? error.message : String(error), identity)
    return false
  }
}

export async function probe(base: string): Promise<{ ok: boolean; version?: string; latencyMs?: number }> {
  const started = Date.now()
  try {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 4500)
    const response = await fetch(`${base}/health`, {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    }).finally(() => clearTimeout(timer))
    if (!response.ok) return { ok: false }
    const payload = (await response.json().catch(() => null)) as {
      version?: string
      data?: { version?: string }
    } | null
    return {
      ok: true,
      version: payload?.version || payload?.data?.version,
      latencyMs: Math.max(1, Date.now() - started),
    }
  } catch {
    return { ok: false }
  }
}

export async function panelStatus(): Promise<PanelStatus> {
  const identity = serverIdentity()
  const entryPath = activeEntryPath()
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (entryPath) headers['x-panel-entry'] = entryPath
  let response: Response
  try {
    response = await fetch(url('/api/panel/status'), { headers })
  } catch (error) {
    markNetworkFailure(error instanceof Error ? error.message : String(error), identity)
    throw error
  }
  const text = await response.text()
  if (isGatewayProxyError(response.status, text)) {
    markNetworkFailure(`HTTP ${response.status}`, identity)
    throw new ApiError(`网关服务暂不可用（HTTP ${response.status}）`, response.status)
  }
  if (response.status === 404) {
    throw new ApiError(
      entryPath
        ? '管理入口返回 404，请核对服务器的安全入口路径是否正确（区分大小写）'
        : '管理入口返回 404；若服务器已启用登录安全入口，请在服务器设置中填写安全入口路径',
      404,
    )
  }
  let payload: { data?: PanelStatus } | null = null
  try {
    payload = text ? (JSON.parse(text) as { data?: PanelStatus } | null) : null
  } catch {
    payload = null
  }
  if (payload) markNetworkSuccess(identity)
  return payload?.data || {}
}
