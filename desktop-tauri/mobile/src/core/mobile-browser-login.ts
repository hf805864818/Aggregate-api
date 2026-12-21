/**
 * 手机端内嵌浏览器登录（方案 2）——原生 WKWebView/WebView 打开插件登录页并抓 Cookie。
 *
 * 对 `browserMode: 'plugin'` 的 Cookie 型插件（插件原本要在网关电脑上自启 Chrome/Edge
 * 并读本机 Cookie 库）：手机上不可能 spawn 浏览器，所以由 App 自己开 WebView 登录页，
 * 原生侧抓 Cookie 后交给「粘贴 Cookie」那条登录方式提交。
 *
 * 每家的映射：登录页 URL、Cookie 允许的 host、判定登录成功的 Cookie 名。
 */
import { Capacitor, registerPlugin } from '@capacitor/core'

type BrowserLoginResult = { ok?: boolean; cookie?: string }

interface BrowserLoginPlugin {
  login(options: {
    url: string
    cookieHosts: string[]
    requiredCookies: string[]
    timeoutMs: number
  }): Promise<BrowserLoginResult>
  cancel(): Promise<void>
}

const BrowserLogin = registerPlugin<BrowserLoginPlugin>('MobileBrowserLogin')

export type BrowserLoginMapping = {
  url: string
  cookieHosts: string[]
  requiredCookies: string[]
}

/** 已知的 Cookie 型插件映射（登录页 + 成功 Cookie 判定）。 */
const MAPPINGS: Record<string, BrowserLoginMapping> = {
  antmaas: {
    url: 'https://maas.antdigital.com/console/token-plan-agent',
    cookieHosts: ['maas.antdigital.com', '.antdigital.com', '.alipay.com'],
    requiredCookies: ['authorization'],
  },
}

export function browserLoginMapping(provider: string): BrowserLoginMapping | null {
  const id = String(provider || '').trim().toLowerCase()
  return MAPPINGS[id] ?? null
}

export function canUseMobileBrowserLogin(provider: string): boolean {
  if (!Capacitor.isPluginAvailable('MobileBrowserLogin')) return false
  return browserLoginMapping(provider) !== null
}

/**
 * 打开 App 内登录页，返回拼好的 Cookie 头（`name=value; ...`）。
 * 用户在页内登录成功后由原生侧抓 Cookie；取消/超时 reject。
 */
export async function openMobileBrowserLogin(provider: string, timeoutMs = 300000): Promise<string> {
  const mapping = browserLoginMapping(provider)
  if (!mapping) throw new Error('该插件暂未配置手机端内嵌登录页')
  const res = await BrowserLogin.login({
    url: mapping.url,
    cookieHosts: mapping.cookieHosts,
    requiredCookies: mapping.requiredCookies,
    timeoutMs,
  })
  const cookie = typeof res?.cookie === 'string' ? res.cookie.trim() : ''
  if (!res?.ok || !cookie) throw new Error('没有拿到登录 Cookie，请重试或改用粘贴 Cookie')
  return cookie
}
