/**
 * 手机端通用登录模型（纯函数，不依赖 Capacitor，可被 Node 单测直接加载）。
 *
 * 这里只做「宿主已经统一下发、但手机端要消费」的字段判断：
 *   - 哪些登录方式能在 App 内 WebView 完成（OAuth / 回环 / 自定义协议回调 / Cookie 登录）；
 *   - 哪些方式由网关侧插件自行启动浏览器（手机端不能直接发起）；
 *   - 登录页里哪些 Cookie 属于本次流程允许回传的范围；
 *   - 回调 URL 是否命中本次流程登记的回调目标。
 *
 * 不保存、不打印任何凭据原文。
 */

export type MobileLoginMethodLike = {
  label?: string
  title?: string
  instructions?: string
  channel?: string
  type?: string
  kind?: string
  browserMode?: string
  desktopOnly?: boolean
  embeddedOnly?: boolean
  localOnly?: boolean
  manualCallback?: boolean
  prompts?: unknown[]
  unavailableReason?: string
  mobileAuth?: MobileWebAuth | null
  cookieCapture?: string | boolean | null
}

export type MobileLoginFlowLike = {
  state?: string
  flow?: string
  authUrl?: string
  url?: string
  script_login?: { mobileAuth?: MobileWebAuth | null } | null
  browserMode?: string
  manualCallback?: boolean
  captureCallback?: boolean
  cookieCapture?: string | null
  allowedHosts?: string[] | null
  loopbackTargets?: string[] | null
  pollIntervalMs?: number
  mobileAuth?: MobileWebAuth | null
}

export type WebViewCookie = {
  name: string
  value: string
  domain?: string
  path?: string
  secure?: boolean
  httpOnly?: boolean
  expiresAt?: number
}

export type MobileAuthResult = {
  ok?: boolean
  kind?: 'callback' | 'cookie' | 'done'
  url?: string
  cookie?: string
  cookies?: WebViewCookie[]
  origin?: string
  localStorage?: Record<string, string>
}

export type MobileWebAuth = {
  url: string
  allowedHosts?: string[]
  allowedOrigins?: string[]
  profile?: string
  capture: { kind: 'localStorage'; keys: string[] } | { kind: 'cookies'; keys?: string[]; required?: string[]; optional?: string[] }
}

export function callbackSaved(result: {accountId?: string; accepted?: boolean; retryable?: boolean; nextUrl?: string; continue?: boolean}): boolean {
  return !!result.accountId?.trim() && result.accepted !== false && !result.retryable && !result.nextUrl && !result.continue
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])
const REDIRECT_KEYS = [
  'redirect_uri',
  'redirect',
  'redirect_url',
  'callback_url',
  'auth_callback_url',
  'navigate_uri',
  'return_url',
]
const AUTH_QUERY_KEYS = ['code', 'authorization_code', 'state', 'error', 'error_description']

export function loginMethodKind(method: MobileLoginMethodLike | null | undefined): string {
  if (!method) return ''
  if (typeof method.type === 'string' && method.type) return method.type
  return typeof method.kind === 'string' ? method.kind : ''
}

/** 该方式要求客户端提供「内嵌浏览器窗口」（桌面 App 内嵌窗口或手机 App 内 WebView 都算）。 */
export function requiresEmbeddedWindow(method: MobileLoginMethodLike | null | undefined): boolean {
  return Boolean(method && (method.desktopOnly === true || method.embeddedOnly === true))
}

/**
 * 网关侧插件自己启动浏览器（Magpie 脚本 opened:true、wps-lingxi 等）。
 * 这类方式没有可供客户端打开的授权地址，手机端不能直接 start。
 */
export function isPluginSideLauncher(method: MobileLoginMethodLike | null | undefined): boolean {
  // A2A-MOBILE-RETURN-FIX: 旧脚本缺省上报 choice，实际却自行启动桌面浏览器。
  if (!method) return false
  const label = method.label || method.title || ''
  if (loginMethodKind(method) === 'oauth' && !method.manualCallback && !requiresEmbeddedWindow(method)
      && !/粘贴回调|paste callback/i.test(label)
      && /独立(?:的)?浏览器|独立窗口登录|Chromium|standalone browser/i.test((label + ' ' + (method.instructions || '')).replaceAll('*', ''))) return true
  if (method.browserMode !== 'plugin') return false
  return !requiresEmbeddedWindow(method)
}

/** 读取网关本机桌面客户端/凭据的方式（不是浏览器问题，手机端没有对应客户端）。 */
export function isLocalClientOnlyMethod(method: MobileLoginMethodLike | null | undefined): boolean {
  const kind = loginMethodKind(method)
  if (kind === 'desktop') return true
  if (kind === 'oauth' && method?.localOnly === true) return true
  return false
}

/** 手机系统浏览器可使用独立的 OAuth 登录标签页；内嵌依赖和 Cookie 抓取仍留在 App 内。 */
export function canRunLoginInSystemBrowser(method: MobileLoginMethodLike | null | undefined, authUrl = ''): boolean {
  if (!method || method.unavailableReason) return false
  if (loginMethodKind(method) !== 'oauth') return false
  if (requiresEmbeddedWindow(method) || isPluginSideLauncher(method) || isLocalClientOnlyMethod(method)) return false
  // 需要人工回填或读 Cookie 的流程不能承诺系统浏览器自动完成，留给 App 内 WebView / 手动回调。
  if (method.mobileAuth || method.cookieCapture || method.manualCallback) return false
  // 只交给系统浏览器 https 授权入口；认证回调由同源网关注册的任务接收，不读 Safari Cookie。
  if (authUrl && !/^https:\/\//i.test(authUrl)) return false
  return true
}


/** 系统认证会话仅能在授权地址明确声明 agent2api-auth 回跳协议时接管；不能劫持网关回环回调。 */
export function systemBrowserCallbackScheme(authUrl: string): string {
  try {
    const url = new URL(authUrl)
    // A2A-AUTH-BROWSER-FIX：系统认证会话由网关代理回环回调时，授权 URL 必须声明手机回传中转地址。
    // 不把插件原有的 127.0.0.1 回调直接交给 ASWebAuthenticationSession，避免在手机本机等错端口。
    for (const key of ['mobile_callback_url', 'redirect_uri', 'redirect']) {
      if (url.searchParams.get(key) === 'agent2api-auth://oauth/callback') return 'agent2api-auth'
    }
    return ''
  } catch { /* 非 URL 回退普通外部浏览器 */ }
  return ''
}
/** 系统浏览器不能取代内嵌 Cookie 捕获；需要粘贴回调的插件仍允许浏览器登录但 UI 必须明示回填。 */
export function systemBrowserNeedsManualCallback(flow: { manualCallback?: boolean; callbackInput?: string } | null | undefined, method: MobileLoginMethodLike | null | undefined): boolean {
  return Boolean(flow?.manualCallback || method?.manualCallback || method?.mobileAuth || method?.cookieCapture)
}

/** 手机系统浏览器仅在远端登录任务具有网关侧轮询时才有自动完成保证。 */
export function systemBrowserLikelyAutoCompletes(flow: { pollIntervalMs?: number; mobileAuth?: unknown; manualCallback?: boolean; callbackInput?: string } | null | undefined, method?: MobileLoginMethodLike | null): boolean {
  if (flow?.mobileAuth || method?.mobileAuth || method?.cookieCapture || flow?.manualCallback || method?.manualCallback) return false
  if (flow?.callbackInput === 'code') return false
  return (Number(flow?.pollIntervalMs) || 0) > 0
}

/**
 * 手机 App 内 WebView 能否直接承载该 OAuth 登录方式。
 * deepseek-web 这类在页面 localStorage 读令牌的方式由调用方额外拦截（provider 特例）。
 */
export function canUseInAppLoginMethod(
  method: MobileLoginMethodLike | null | undefined,
  inAppAvailable: boolean,
): boolean {
  if (!method || !inAppAvailable) return false
  if (method.unavailableReason) return false
  if (loginMethodKind(method) !== 'oauth') return false
  if (isPluginSideLauncher(method)) return false
  if (isLocalClientOnlyMethod(method)) return false
  return true
}

// A2A-MOBILE-CHANNEL-FIX: 渠道仅用于匹配同一份声明里的入口，不按 provider 名称硬编码。
function cleanLoginLabel(method: MobileLoginMethodLike): string {
  return String(method.label || method.title || '').replace(/[*_`]/g, '').trim()
}

function sameChannelText(raw: string): string {
  const value = raw.toLowerCase().replace(/\s+/g, ' ').trim()
  if (!value || /^(?:网页|web|oauth|浏览器|独立浏览器|手机|扫码|回调|callback|手动|manual|api|key|cookie|token|凭据|账号|登录|默认|login|sign in)$/i.test(value)) return ''
  return value
}

/** 只从明确的 channel 字段或标签前缀提取渠道；无法唯一识别时返回空，不猜。 */
export function loginMethodChannel(method: MobileLoginMethodLike | null | undefined): string {
  if (!method) return ''
  const explicit = sameChannelText(String(method.channel || ''))
  if (explicit) return explicit
  const label = cleanLoginLabel(method)
  const head = label.split(/[（(【\[：:|｜]|\b(?:sign in|log in|login|oauth)\b|登录|登陆|授权|回调|粘贴|paste/i)[0]
  return sameChannelText(head)
}

export function isManualCallbackMethod(method: MobileLoginMethodLike | null | undefined): boolean {
  if (!method || loginMethodKind(method) !== 'oauth') return false
  if (method.manualCallback === true) return true
  return /(?:粘贴|填写|输入|提交|回填)[^。\n]{0,10}(?:回调|授权码|callback)|(?:paste)[^\n]{0,12}callback/i.test(cleanLoginLabel(method))
}

/** 同一授权失败时只退到同渠道可用入口，无法匹配返回 -1。 */
export function fallbackLoginMethodIndex(
  methods: readonly MobileLoginMethodLike[], failedIndex: number, inAppAvailable: boolean,
): number {
  const usable = methods.map((method,index)=>({method,index})).filter(({method}) => {
    if (method.unavailableReason || isPluginSideLauncher(method) || isLocalClientOnlyMethod(method)) return false
    return inAppAvailable || !requiresEmbeddedWindow(method)
  })
  const channel = loginMethodChannel(methods[failedIndex])
  const candidates = usable.filter(({method,index})=>index!==failedIndex && loginMethodKind(method)==='oauth')
  if (channel) {
    const same = candidates.filter(({method})=>loginMethodChannel(method)===channel)
    return (same.find(({method})=>isManualCallbackMethod(method)) || same[0])?.index ?? -1
  }
  // 失败方式本身无法识别渠道时，只退到没有渠道声明的入口，避免跨渠道。
  return candidates.find(({method})=>!loginMethodChannel(method))?.index ?? -1
}

/**
 * 手机端默认选中的登录方式：
 *   1. 有 App 内 WebView 时，优先能直接在 App 内完成的 OAuth 方式（如 kuku / doubaowork）；
 *   2. 否则优先带输入项的粘贴方式（Cookie / 令牌 / API Key，如 antmaas 的粘贴 Cookie）；
 *   3. 再退到其它可用方式。
 * 网关侧自启浏览器（opened:true）与本机客户端读取方式不参与默认选择。
 */
export function pickMobileLoginMethodIndex(
  methods: readonly MobileLoginMethodLike[],
  inAppAvailable: boolean,
): number {
  if (!methods.length) return 0
  const usable = methods
    .map((method, index) => ({ method, index }))
    .filter(({ method }) => {
      if (method.unavailableReason) return false
      if (isPluginSideLauncher(method)) return false
      if (isLocalClientOnlyMethod(method)) return false
      if (!inAppAvailable && requiresEmbeddedWindow(method)) return false
      return true
    })
  if (!usable.length) return 0
  const needsFallback = methods.some(m => Boolean(m.unavailableReason) || isPluginSideLauncher(m) || isLocalClientOnlyMethod(m))
  if (inAppAvailable) {
    const direct = usable.find(({ method }) => loginMethodKind(method) === 'oauth' && !isManualCallbackMethod(method))
    const manual = usable.filter(({ method }) => isManualCallbackMethod(method))
    if (manual.length) {
      const channel = direct?.method ? loginMethodChannel(direct.method) : ''
      const exact = channel ? manual.find(({ method }) => loginMethodChannel(method) === channel) : undefined
      if (exact && (needsFallback || methods.some(isManualCallbackMethod))) return exact.index
      if (!direct) return manual[0].index
    }
    if (direct) return direct.index
    const web = usable.find(({ method }) => loginMethodKind(method) === 'oauth')
    if (web) return web.index
  }
  const withPrompts = usable.find(
    ({ method }) =>
      (loginMethodKind(method) === 'api' || loginMethodKind(method) === 'oauth') &&
      Array.isArray(method.prompts) &&
      method.prompts.length > 0,
  )
  if (withPrompts) return withPrompts.index
  const oauth = usable.find(({ method }) => loginMethodKind(method) === 'oauth')
  if (oauth) return oauth.index
  return usable[0].index
}

/** 归一化插件声明的 Cookie 允许域：去掉前导点/通配符与小写。 */
export function normalizeCookieHosts(hosts: readonly string[] | null | undefined): string[] {
  const result: string[] = []
  for (const raw of hosts || []) {
    const host = String(raw || '')
      .trim()
      .toLowerCase()
      .replace(/^\*?\./, '')
      .replace(/\.+$/, '')
    if (!host || host.includes('/') || host.includes(' ')) continue
    if (!result.includes(host)) result.push(host)
  }
  return result
}

export function hostMatchesAllowed(host: string, allowed: readonly string[]): boolean {
  const normalized = String(host || '').toLowerCase().replace(/^\.+/, '').replace(/\.+$/, '')
  if (!normalized) return false
  return allowed.some(item => normalized === item || normalized.endsWith(`.${item}`))
}

export function isLoopbackHost(host: string | null | undefined): boolean {
  return LOOPBACK_HOSTS.has(String(host || '').toLowerCase())
}

function parseUrl(raw: string): URL | null {
  try {
    return new URL(raw)
  } catch {
    return null
  }
}

function queryPairs(url: URL): Array<[string, string]> {
  const pairs: Array<[string, string]> = []
  url.searchParams.forEach((value, key) => pairs.push([key, value]))
  const hash = url.hash.startsWith('#') ? url.hash.slice(1) : url.hash
  const queryStart = hash.indexOf('?')
  if (queryStart >= 0) {
    const hashParams = new URLSearchParams(hash.slice(queryStart + 1))
    hashParams.forEach((value, key) => pairs.push([key, value]))
  }
  return pairs
}

/**
 * 从本次登录启动结果里推导客户端应拦截的回调目标：
 *   - 宿主下发的 loopbackTargets（插件登记的本机接收端）；
 *   - 授权地址（含 hash 路由查询串）里的 redirect_uri 等参数。
 * 自定义协议（如 office-raccoon://）由原生容器直接按非 http(s) 导航识别，不在列表里。
 */
export function extractCallbackTargets(
  authUrl: string | null | undefined,
  loopbackTargets: readonly string[] | null | undefined,
): string[] {
  const targets: string[] = []
  const add = (raw: string) => {
    const url = parseUrl(raw)
    if (!url || !url.host) return
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return
    if (url.username || url.password) return
    const normalized = url.origin + url.pathname
    if (!targets.includes(normalized)) targets.push(normalized)
  }
  for (const target of loopbackTargets || []) add(String(target || ''))
  const start = parseUrl(String(authUrl || ''))
  if (start) {
    for (const [key, value] of queryPairs(start)) {
      if (!REDIRECT_KEYS.includes(key.toLowerCase())) continue
      add(value)
    }
  }
  return targets
}

function targetMatches(url: URL, target: URL): boolean {
  if (url.protocol !== target.protocol) return false
  const host = url.hostname.toLowerCase()
  const targetHost = target.hostname.toLowerCase()
  const sameHost =
    host === targetHost ||
    (isLoopbackHost(host) && isLoopbackHost(targetHost) && url.protocol === 'http:')
  if (!sameHost) return false
  const urlPort = url.port || (url.protocol === 'https:' ? '443' : url.protocol === 'http:' ? '80' : '')
  const targetPort = target.port || (target.protocol === 'https:' ? '443' : target.protocol === 'http:' ? '80' : '')
  if (urlPort !== targetPort) return false
  const targetPath = target.pathname || '/'
  if (targetPath === '/' || targetPath === '/*') return true
  return url.pathname === targetPath
}

/**
 * 这个地址是否应当视为本次登录的回调（原生导航拦截与单测共用同一判定）。
 * 初始授权页本身不应被当成回调：调用方先排除「与 startURL 完全相同」的地址。
 */
export function isCallbackUrl(rawUrl: string, targets: readonly string[]): boolean {
  const url = parseUrl(rawUrl)
  if (!url) return false
  const scheme = url.protocol.toLowerCase()
  if (scheme === 'about:' || scheme === 'javascript:' || scheme === 'data:' || scheme === 'blob:' || scheme === 'file:') {
    return false
  }
  // 自定义协议（office-raccoon://、orcaterm:// 等）：浏览器无法处理，必然是在回跳。
  if (scheme !== 'http:' && scheme !== 'https:') return true
  let matchedTarget = false
  for (const raw of targets || []) {
    const target = parseUrl(raw)
    if (target && targetMatches(url, target)) {
      matchedTarget = true
      break
    }
  }
  if (matchedTarget) return true
  // 没有登记回调目标时才用回环特征兜底；登记了目标就只认目标端口/路径，
  // 避免把本机登录页或其它回环服务误判成回调。
  if ((!targets || targets.length === 0) && isLoopbackHost(url.hostname)) {
    const pairs = queryPairs(url)
    if (pairs.some(([key]) => AUTH_QUERY_KEYS.includes(key.toLowerCase()))) return true
    if (/(^|\/)(callback|oauth2?\/callback|auth\/callback)(\/|$)/i.test(url.pathname)) return true
  }
  return false
}

/**
 * 本次流程是否需要抓取登录页 Cookie 后回传：
 *   - 插件声明 cookieCapture（如 wps-lingxi 的内嵌窗口登录）；
 *   - browserMode=plugin 且明确 captureCallback=false / manualCallback=false 的 Cookie 型登录
 *     （官方 kuku / dumate / doubaowork 等 sdk::cookie_login 流程）；
 *   - 部分 SDK 的 login.start 没有 login_ui 装饰，此时回退看方法是否声明了内嵌窗口。
 */
export function isCookieCaptureFlow(
  flow: MobileLoginFlowLike | null | undefined,
  method?: MobileLoginMethodLike | null,
): boolean {
  if (!flow) return false
  if (flow.cookieCapture) return true
  if (flow.mobileAuth) return flow.mobileAuth.capture?.kind === 'cookies'
  const pluginMode = flow.browserMode === 'plugin' || method?.browserMode === 'plugin'
  if (!pluginMode) return false
  if (flow.manualCallback === true) return false
  if (flow.captureCallback === true) return false
  if (flow.captureCallback === false) return true
  return Boolean(method && (method.desktopOnly === true || method.embeddedOnly === true))
}

/** A2A-MOBILE-AUTH-PLUGIN-FIX：手机 WebView 授权流程，不按 provider 写特例。 */
export function mobileWebAuthOf(
  flow: MobileLoginFlowLike | null | undefined,
  method?: MobileLoginMethodLike | null,
): MobileWebAuth | null {
  const mobile = flow ? (flow.mobileAuth || flow.script_login?.mobileAuth) : method?.mobileAuth
  if (!mobile || typeof mobile.url !== 'string' || !/^https:\/\//i.test(mobile.url)) return null
  const kind = mobile.capture?.kind
  if (kind === 'localStorage') {
    const keys = (mobile.capture.keys || []).filter((key): key is string => typeof key === 'string' && key.length > 0)
    return keys.length ? { url: mobile.url, allowedHosts: mobile.allowedHosts || [], allowedOrigins: mobile.allowedOrigins, profile: mobile.profile, capture: { kind, keys } } : null
  }
  if (kind === 'cookies') return { url: mobile.url, allowedHosts: mobile.allowedHosts || [], allowedOrigins: mobile.allowedOrigins, profile: mobile.profile, capture: mobile.capture }
  return null
}

/**
 * 从 WebView 读回的 Cookie 里按插件声明的允许域筛选。
 * 不允许域为空时返回空：宁可不回传，也不扩大读取范围。
 */
export function filterCookiesForHosts(
  cookies: readonly WebViewCookie[] | null | undefined,
  allowedHosts: readonly string[] | null | undefined,
): WebViewCookie[] {
  const allowed = normalizeCookieHosts(allowedHosts)
  if (!allowed.length) return []
  const now = Date.now()
  const result: WebViewCookie[] = []
  for (const cookie of cookies || []) {
    const name = String(cookie?.name || '')
    const value = String(cookie?.value ?? '')
    if (!name || value.length > 8192) continue
    if (cookie?.expiresAt && cookie.expiresAt > 0 && cookie.expiresAt * 1000 < now) continue
    if (!hostMatchesAllowed(String(cookie?.domain || ''), allowed)) continue
    result.push(cookie)
  }
  return result
}

/** 拼 Cookie 头：同名的按域名更具体者优先（先长后短），并限制总长度。 */
export function buildCookieHeader(
  cookies: readonly WebViewCookie[] | null | undefined,
  allowedHosts?: readonly string[] | null,
): string {
  const list = allowedHosts ? filterCookiesForHosts(cookies, allowedHosts) : [...(cookies || [])]
  const sorted = [...list].sort((a, b) => {
    const domainDelta = String(b.domain || '').length - String(a.domain || '').length
    if (domainDelta !== 0) return domainDelta
    return String(b.path || '').length - String(a.path || '').length
  })
  const seen = new Set<string>()
  const parts: string[] = []
  let bytes = 0
  for (const cookie of sorted) {
    if (seen.has(cookie.name)) continue
    if (/[\r\n;]/.test(cookie.value)) continue
    seen.add(cookie.name)
    const part = `${cookie.name}=${cookie.value}`
    bytes += part.length + 2
    if (bytes > 48 * 1024) break
    parts.push(part)
  }
  return parts.join('; ')
}

/**
 * 提交给 `/api/session/login/callback` 的 `callbackUrl`：
 * 默认就是 Cookie 请求头；插件侧 sdk::cookie_login 会把它作为 code/url 交给自己的
 * 凭据解析与在线验证，网关不解释它。后续若某插件要求 JSON 载荷，只需在这里按
 * provider 增加格式化分支，不需要改登录流程。
 */
export function cookieCallbackPayload(
  provider: string,
  cookies: readonly WebViewCookie[] | null | undefined,
  allowedHosts?: readonly string[] | null,
): string {
  const header = buildCookieHeader(cookies, allowedHosts)
  if (!header) return ''
  return header
}

/** start 响应里拿到的登录地址（兼容 authUrl / url 两个字段）。 */
export function flowAuthUrl(flow: MobileLoginFlowLike | null | undefined): string {
  return String(flow?.authUrl || flow?.url || '').trim()
}
export type DynamicLoginWaitLike = {
  pending?: boolean
  done?: boolean
  saved?: boolean | null
  error?: string
  session?: { accountUid?: string; accountId?: string } | null
}

export type DynamicLoginWaitOutcome =
  | { kind: 'pending' }
  | { kind: 'saved' }
  | { kind: 'error'; message: string }

/**
 * A2A-MOBILE-LOGIN-WAIT-FIX: 统一 /api/session/login/wait 的终态判定。
 * 托管登录返回 saved=true/false/null；普通 OAuth / Cookie 登录成功只返回
 * { done:true, session:{accountUid} }，没有 saved 字段，不能据此判成未保存。
 */
export function classifyDynamicLoginWait(wait: DynamicLoginWaitLike | null | undefined): DynamicLoginWaitOutcome {
  if (!wait) return { kind: 'pending' }
  if (wait.error) return { kind: 'error', message: String(wait.error) }
  if (!wait.done) return { kind: 'pending' }
  if (wait.saved === true) return { kind: 'saved' }
  const account = wait.session?.accountUid || wait.session?.accountId || ''
  if (wait.saved === undefined && typeof account === 'string' && account.trim()) {
    return { kind: 'saved' }
  }
  return { kind: 'error', message: '账号尚未保存，请重新登录' }
}

/**
 * wait / poll 的 HTTP 错误是否已经不可重试。网络错误(0)/超时(408)/限流(429)/5xx
 * 交给下一次轮询；其余 4xx（如 404 登录任务不存在或已过期）必须停止轮询并提示。
 */
export function terminalWaitErrorMessage(error: unknown): string | null {
  if (!error || typeof error !== 'object') return null
  const candidate = error as { name?: unknown; status?: unknown; message?: unknown }
  if (candidate.name === 'AbortError') return null
  const status = candidate.status
  if (typeof status !== 'number' || status < 400) return null
  if (status === 408 || status === 429 || status >= 500) return null
  return typeof candidate.message === 'string' && candidate.message.trim() ? candidate.message.trim() : '登录任务已失效，请重新登录'
}
