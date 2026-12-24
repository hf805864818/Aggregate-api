/**
 * 手机端 App 内登录 WebView —— 原生容器桥接。
 *
 * 两个用途（都由同一个原生容器完成，不按插件写登录协议）：
 *   1. 通用 OAuth/授权链接：打开宿主 `login.start` 返回的 authUrl，拦截回环/自定义协议
 *      回调并返回完整 URL，由调用方提交 `/api/session/login/callback` 或托管 `interaction`；
 *   2. Cookie 型登录：打开宿主返回的官方登录页，用户在页面内登录完成后点「完成登录」，
 *      原生侧只读取插件声明的 allowedHosts 范围内 Cookie，返回后由调用方交回同一 flow。
 *
 * 另保留少量网关侧自启浏览器（opened:true）插件的登录页映射兜底：这类插件不提供
 * 授权 URL，只能由 App 自己打开已知的官方登录页抓 Cookie，再走该插件的「粘贴 Cookie」方式。
 */
import { Capacitor, registerPlugin } from '@capacitor/core'
import {
  cookieCallbackPayload,
  filterCookiesForHosts,
  mobileWebAuthOf,
  normalizeCookieHosts,
  type MobileAuthResult,
  type MobileLoginFlowLike,
  type MobileLoginMethodLike,
  type WebViewCookie,
} from './mobile-login-model'

interface BrowserLoginPlugin {
  openAuth(options: {
    url: string
    allowedHosts: string[]
    callbackTargets: string[]
    captureCookies: boolean
    captureCallback: boolean
    captureStorage?: boolean
    storageKeys?: string[]
    timeoutMs: number
  }): Promise<MobileAuthResult>
  cancel(): Promise<void>
}

const BrowserLogin = registerPlugin<BrowserLoginPlugin>('MobileBrowserLogin')
const BrowserAuth = registerPlugin<{ open(options: { url: string; callbackScheme: string; timeoutMs: number }): Promise<{ ok?: boolean; callbackUrl?: string }>; cancel(): Promise<void>; consume(): Promise<{ callbackUrl?: string }> }>('MobileBrowserAuth')

/** 当前客户端是否具备 App 内登录 WebView（仅打包后的 iOS/Android App 为 true）。 */
export function isInAppAuthAvailable(): boolean {
  try {
    if (!Capacitor.isNativePlatform()) return false
    return Capacitor.isPluginAvailable('MobileBrowserLogin')
  } catch {
    return false
  }
}

export type InAppAuthRequest = {
  url: string
  allowedHosts?: string[]
  callbackTargets?: string[]
  captureCookies?: boolean
  captureCallback?: boolean
  captureStorage?: boolean
  storageKeys?: string[]
  timeoutMs?: number
}

/**
 * 打开 App 内登录窗口。回调拦截返回 kind='callback'；Cookie 登录返回 kind='cookie'。
 * 取消/超时/非法地址 reject。
 */
export async function openInAppAuth(request: InAppAuthRequest): Promise<MobileAuthResult> {
  const url = String(request.url || '').trim()
  if (!/^https?:\/\//i.test(url)) throw new Error('登录地址无效')
  const timeoutMs = Math.max(30_000, Math.min(request.timeoutMs || 300_000, 15 * 60_000))
  const result = await BrowserLogin.openAuth({
    url,
    allowedHosts: normalizeCookieHosts(request.allowedHosts || []),
    callbackTargets: (request.callbackTargets || []).filter(item => /^https?:\/\//i.test(String(item || ''))),
    captureCookies: request.captureCookies === true,
    captureCallback: request.captureCallback !== false,
    captureStorage: request.captureStorage === true,
    storageKeys: (request.storageKeys || []).filter(key => typeof key === 'string' && key.length > 0).slice(0, 16),
    timeoutMs,
  })
  if (!result || result.ok === false) throw new Error('登录窗口未返回结果')
  return result
}

/**
 * A2A-MOBILE-AUTH-PLUGIN-FIX：插件声明了 mobileAuth 时，手机 App 内 WebView 打开官方
 * 登录页并只捕获声明的 Cookie / localStorage 值，结果交给宿主 /api/session/login/callback。
 * 不按 provider 写死；无 mobileAuth 返回 null，旧流程不受影响。
 */
export async function openMobileWebAuth(
  flow: MobileLoginFlowLike | null | undefined,
  method?: MobileLoginMethodLike | null,
  timeoutMs = 300_000,
): Promise<{ kind: 'cookie' | 'localStorage'; payload: string } | null> {
  const mobile = mobileWebAuthOf(flow, method)
  if (!mobile) return null
  if (!isInAppAuthAvailable()) throw new Error('当前客户端不支持 App 内登录窗口')
  if (mobile.capture.kind === 'localStorage') {
    const keys = mobile.capture.keys.filter(key => /^[A-Za-z0-9_.-]{1,64}$/.test(key)).slice(0, 16)
    if (!keys.length) throw new Error('当前登录方式没有声明可读取的页面存储')
    mobile.capture.keys = keys
  }
  const result = mobile.capture.kind === 'localStorage'
    ? await openInAppAuth({
        url: mobile.url,
        allowedHosts: mobile.allowedHosts || [],
        callbackTargets: [],
        captureCookies: false,
        captureCallback: false,
        captureStorage: true,
        storageKeys: mobile.capture.keys,
        timeoutMs,
      })
    : await openInAppAuth({
        url: mobile.url,
        allowedHosts: mobile.allowedHosts || [],
        callbackTargets: [],
        captureCookies: true,
        captureCallback: false,
        timeoutMs,
      })
  if (mobile.capture.kind === 'localStorage') {
    const origin = String(result.origin || '').trim().toLowerCase()
    const expected = new URL(mobile.url).origin.toLowerCase()
    const allowedOrigins = Array.isArray(mobile.allowedOrigins) && mobile.allowedOrigins.length
      ? mobile.allowedOrigins.map(value => { try { return new URL(value).origin.toLowerCase() } catch { return '' } })
      : [expected]
    if (!allowedOrigins.includes(origin)) throw new Error('手机登录页来源不在允许范围内')
    const values = result.localStorage && typeof result.localStorage === 'object' ? result.localStorage : {}
    const picked: Record<string, string> = {}
    for (const key of mobile.capture.keys) {
      const value = typeof values[key] === 'string' ? values[key].trim() : ''
      if (!value) throw new Error(`手机登录页尚未返回所需凭据（${key}），请完成登录后再试`)
      picked[key] = value
    }
    return { kind: 'localStorage', payload: JSON.stringify({ kind: 'localStorage', origin, values: picked }) }
  }
  const cookies: WebViewCookie[] = Array.isArray(result.cookies) ? result.cookies : []
  const filtered = filterCookiesForHosts(cookies, mobile.allowedHosts || [])
  const declared = mobile.capture
  const wanted = new Set([...(declared.keys || []), ...(declared.required || []), ...(declared.optional || [])])
  const selected = wanted.size ? filtered.filter(cookie => wanted.has(cookie.name)) : filtered
  const missing = (declared.required || []).filter(name => !selected.some(cookie => cookie.name === name))
  if (missing.length > 0) throw new Error(`手机登录页尚未返回所需凭据（${missing.join(' / ')}），请完成登录后再试`)
  if (!selected.length) throw new Error('没有读取到登录凭据，请在页面内完成登录后再点「完成登录」')
  return {
    kind: 'cookie',
    payload: JSON.stringify({ kind: 'cookie', url: String(result.url || ''), cookies: selected }),
  }
}


export type SystemBrowserAuthPending = { base: string; state: string; provider?: string; methodIndex?: number }
const SYSTEM_AUTH_PENDING = 'agent2api.systemAuthPending'

export function saveSystemBrowserAuthPending(pending: SystemBrowserAuthPending): void {
  try { if (typeof localStorage !== 'undefined') localStorage.setItem(SYSTEM_AUTH_PENDING, JSON.stringify(pending)) } catch { /* ignore */ }
}
export function readSystemBrowserAuthPending(): SystemBrowserAuthPending | null {
  try {
    if (typeof localStorage === 'undefined') return null
    const raw = localStorage.getItem(SYSTEM_AUTH_PENDING); if (!raw) return null
    const value = JSON.parse(raw) as Partial<SystemBrowserAuthPending>
    return typeof value.state === 'string' && value.state && typeof value.base === 'string' && value.base ? value as SystemBrowserAuthPending : null
  } catch { return null }
}
export function clearSystemBrowserAuthPending(): void {
  try { if (typeof localStorage !== 'undefined') localStorage.removeItem(SYSTEM_AUTH_PENDING) } catch { /* ignore */ }
}
export async function consumeSystemBrowserAuth(): Promise<string> {
  if (!hasSystemBrowserAuth()) return ''
  try { const result = await BrowserAuth.consume(); return typeof result?.callbackUrl === 'string' ? result.callbackUrl : '' } catch { return '' }
}

/** 系统浏览器授权（ASWebAuthenticationSession / Android Custom Tabs）：完成授权后把完整回调 URL 返回给 App。
 * 与内嵌 WebView 不同，它使用系统浏览器和独立认证会话；不支持或取消时返回已取消。
 */
export function hasSystemBrowserAuth(): boolean {
  try { return Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('MobileBrowserAuth') } catch { return false }
}

export async function openSystemBrowserAuth(input: { url: string; callbackScheme: string; timeoutMs?: number }): Promise<{ ok: boolean; callbackUrl?: string }> {
  const url = String(input.url || '').trim()
  if (!/^https?:\/\//i.test(url)) throw new Error('授权地址无效')
  if (!/^[a-z][a-z0-9+.-]*$/i.test(input.callbackScheme)) throw new Error('系统授权回调协议无效')
  const timeoutMs = Math.max(30_000, Math.min(input.timeoutMs || 300_000, 15 * 60_000))
  const result = await BrowserAuth.open({ url, callbackScheme: input.callbackScheme, timeoutMs })
  if (!result || result.ok === false) throw new Error('系统浏览器授权已取消')
  return { ok: true, callbackUrl: result.callbackUrl || '' }
}

export async function cancelInAppAuth(): Promise<void> {
  if (hasSystemBrowserAuth()) void BrowserAuth.cancel().catch(() => {})
  try {
    await BrowserLogin.cancel()
  } catch {
    /* 没有打开的窗口时忽略 */
  }
}

/** 网关侧插件自启浏览器（opened:true）的已知登录页映射，仅作兜底。 */
export type LegacyLoginMapping = {
  url: string
  cookieHosts: string[]
  requiredCookies: string[]
}

const LEGACY_MAPPINGS: Record<string, LegacyLoginMapping> = {
  // Magpie 插件 opencode-antmaas-auth：authorize() 返回 { url: "", opened: true }，
  // 登录协议写死在插件的 Chromium 自动化里。手机端改走它自己的「粘贴 Cookie」方式。
  antmaas: {
    url: 'https://maas.antdigital.com/console/token-plan-agent',
    cookieHosts: ['maas.antdigital.com', '.antdigital.com', '.alipay.com'],
    requiredCookies: ['authorization'],
  },
}

export function legacyLoginMapping(provider: string): LegacyLoginMapping | null {
  const id = String(provider || '').trim().toLowerCase()
  return LEGACY_MAPPINGS[id] ?? null
}

export function hasLegacyInAppLogin(provider: string): boolean {
  return isInAppAuthAvailable() && legacyLoginMapping(provider) !== null
}

export type LegacyLoginOutcome = { ok: boolean; cookie: string }

/**
 * 打开映射里的官方登录页，等用户在页内完成登录并点「完成登录」，
 * 只回传映射声明的 Cookie 域。返回可直接写入「粘贴 Cookie」输入框的 Cookie 头。
 */
export async function openLegacyCookieLogin(provider: string, timeoutMs = 300_000): Promise<LegacyLoginOutcome> {
  const mapping = legacyLoginMapping(provider)
  if (!mapping) throw new Error('该插件未提供手机端 App 内登录入口')
  const result = await openInAppAuth({
    url: mapping.url,
    allowedHosts: mapping.cookieHosts,
    callbackTargets: [],
    // 映射里的 Cookie 由 App 自己读取，不拦截页面回跳；登录完成由用户点「完成登录」确认。
    captureCookies: true,
    captureCallback: false,
    timeoutMs,
  })
  const cookies: WebViewCookie[] = Array.isArray(result.cookies) ? result.cookies : []
  const filtered = filterCookiesForHosts(cookies, mapping.cookieHosts)
  const names = new Set(filtered.map(item => item.name))
  const missing = mapping.requiredCookies.filter(name => !names.has(name))
  if (missing.length > 0) {
    throw new Error(`没有检测到登录后的会话 Cookie（${missing.join(' / ')}），请在页面里完成登录后再点「完成登录」`)
  }
  const cookie = filtered.length
    ? cookieCallbackPayload(provider, filtered, mapping.cookieHosts)
    : String(result.cookie || '').trim()
  if (!cookie) throw new Error('没有拿到登录 Cookie，请重试或改用粘贴 Cookie')
  return { ok: true, cookie }
}
