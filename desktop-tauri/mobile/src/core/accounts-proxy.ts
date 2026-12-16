/**
 * 手机端出站代理表单纯逻辑（N-07）。
 *
 * 形态与服务端 `core::proxies` / 桌面 `accounts-proxy-form.tsx` 一致：
 *   null                                      → 系统代理
 *   { source: 'direct' }                      → 直连
 *   { source: 'pool', proxyId }               → 已保存的代理（代理池条目）
 *   { source: 'rotate', all: true }           → 轮询全部启用节点
 *   { source: 'rotate', all: false, proxyIds }→ 轮询指定节点
 *   { source: 'clash', listenerUid }          → EasyClash 出口
 *   { source: 'custom', protocol, host, port, username, password, nonDirect? } → 自定义
 */

import { t } from './i18n'

export type ProxyProtocol = 'http' | 'socks5'

export type ProxyDraftMode = 'system' | 'direct' | 'pool' | 'rotate' | 'clash' | 'custom'

export type ProxyDraft = {
  mode: ProxyDraftMode
  proxyId: string
  rotateAll: boolean
  rotateIds: string[]
  listenerUid: string
  protocol: ProxyProtocol
  host: string
  port: string
  username: string
  password: string
  nonDirect: boolean
}

export type ProxyPayload =
  | null
  | { source: 'direct' }
  | { source: 'pool'; proxyId: string }
  | { source: 'rotate'; all: boolean; proxyIds?: string[] }
  | { source: 'clash'; listenerUid: string }
  | {
      source: 'custom'
      protocol: ProxyProtocol
      host: string
      port: number
      username: string
      password: string
      nonDirect?: boolean
    }

export type ProxyReadError =
  | 'proxy_retired'
  | 'proxy_clash_required'
  | 'proxy_pool_required'
  | 'proxy_rotate_required'
  | 'proxy_host_required'
  | 'proxy_port_invalid'

export type ProxyReadResult =
  | { ok: true; value: ProxyPayload }
  | { ok: false; error: ProxyReadError }

export type ProxyPoolLike = {
  id: string
  name?: string
  enabled?: boolean
  resolveError?: string | null
  protocol?: string
  host?: string
  port?: number | null
}

export type ClashOptionLike = {
  uid?: string
  name?: string
  port?: number
  enabled?: boolean
  profileActive?: boolean
}

export type ProxyAccountSource = {
  proxy?: {
    source?: string
    id?: string
    label?: string
    error?: string
    protocol?: string
    host?: string
    port?: number | null
    config?: {
      source?: string
      proxyId?: string
      proxyIds?: string[]
      all?: boolean
      listenerUid?: string
      protocol?: string
      host?: string
      port?: number
      username?: string
      password?: string
      nonDirect?: boolean
    } | null
  } | null
}

export const ROTATE_TEST_LIMIT = 8

export function initialProxyDraft(): ProxyDraft {
  return {
    mode: 'system',
    proxyId: '',
    rotateAll: true,
    rotateIds: [],
    listenerUid: '',
    protocol: 'http',
    host: '',
    port: '',
    username: '',
    password: '',
    nonDirect: false,
  }
}

export function accountProxySource(account: ProxyAccountSource): string {
  const proxy = account.proxy
  const source = proxy?.config?.source || proxy?.source || 'system'
  return source || 'system'
}

export function proxyDraftOf(account: ProxyAccountSource): ProxyDraft {
  const proxy = account.proxy
  const config = proxy?.config || null
  const source = proxy?.config?.source || proxy?.source || 'system'
  const rotate = source === 'rotate'
  return {
    mode: source === 'direct'
      ? 'direct'
      : source === 'pool'
        ? 'pool'
        : rotate
          ? 'rotate'
          : source === 'clash'
            ? 'clash'
            : source === 'custom'
              ? 'custom'
              : 'system',
    proxyId: source === 'pool' ? String(config?.proxyId || proxy?.id || '') : '',
    listenerUid: source === 'clash' ? String(config?.listenerUid || '') : '',
    rotateAll: rotate ? config?.all !== false : true,
    rotateIds: rotate && Array.isArray(config?.proxyIds) ? config!.proxyIds!.map(String) : [],
    protocol: config?.protocol === 'socks5' ? 'socks5' : 'http',
    host: String(config?.host || (source === 'custom' ? proxy?.host : '') || ''),
    port: (() => {
      const value = config?.port ?? (source === 'custom' ? proxy?.port : null)
      return value === undefined || value === null ? '' : String(value)
    })(),
    username: String(config?.username || ''),
    password: String(config?.password || ''),
    nonDirect: config?.nonDirect === true,
  }
}

export function proxyDraftDirty(draft: ProxyDraft): boolean {
  return draft.mode !== 'system'
}

export function readProxyDraft(draft: ProxyDraft): ProxyReadResult {
  if (draft.mode === 'system') return { ok: true, value: null }
  if (draft.mode === 'direct') return { ok: true, value: { source: 'direct' } }
  if (draft.mode === 'clash') {
    if (!draft.listenerUid.trim()) return { ok: false, error: 'proxy_clash_required' }
    return { ok: true, value: { source: 'clash', listenerUid: draft.listenerUid.trim() } }
  }
  if (draft.mode === 'pool') {
    if (!draft.proxyId.trim()) return { ok: false, error: 'proxy_pool_required' }
    return { ok: true, value: { source: 'pool', proxyId: draft.proxyId.trim() } }
  }
  if (draft.mode === 'rotate') {
    if (draft.rotateAll) return { ok: true, value: { source: 'rotate', all: true } }
    const ids = [...new Set(draft.rotateIds.map(id => id.trim()).filter(Boolean))]
    if (!ids.length) return { ok: false, error: 'proxy_rotate_required' }
    return { ok: true, value: { source: 'rotate', all: false, proxyIds: ids } }
  }
  const host = draft.host.trim()
  if (!host) return { ok: false, error: 'proxy_host_required' }
  const port = Number(draft.port)
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { ok: false, error: 'proxy_port_invalid' }
  return {
    ok: true,
    value: {
      source: 'custom',
      protocol: draft.protocol === 'socks5' ? 'socks5' : 'http',
      host,
      port,
      username: draft.username.trim(),
      password: draft.password,
      nonDirect: draft.nonDirect === true,
    },
  }
}

export type SystemProxyResult =
  | { ok: true; proxy: { protocol: ProxyProtocol; host: string; port: number; username: string; password: string } }
  | { ok: false; error: 'system_proxy_missing' | 'system_proxy_invalid' }

/** 解析 `GET /api/proxies/system` 的 `{ proxy }` 响应（与桌面 readSystemProxy 同口径）。 */
export function readSystemProxyResponse(raw: unknown): SystemProxyResult {
  const payload = raw && typeof raw === 'object' ? (raw as Record<string, unknown>).proxy : undefined
  if (payload == null) return { ok: false, error: 'system_proxy_missing' }
  if (typeof payload !== 'object' || Array.isArray(payload)) return { ok: false, error: 'system_proxy_invalid' }
  const item = payload as Record<string, unknown>
  if (
    item.source !== 'custom'
    || (item.protocol !== 'http' && item.protocol !== 'socks5')
    || typeof item.host !== 'string'
    || !item.host.trim()
    || typeof item.port !== 'number'
    || !Number.isInteger(item.port)
    || item.port < 1
    || item.port > 65535
    || typeof item.username !== 'string'
    || typeof item.password !== 'string'
  ) {
    return { ok: false, error: 'system_proxy_invalid' }
  }
  return {
    ok: true,
    proxy: {
      protocol: item.protocol,
      host: item.host.trim(),
      port: item.port,
      username: item.username,
      password: item.password,
    },
  }
}

/** 用系统代理返回值覆盖自定义草稿（其余字段保留）。 */
export function draftWithSystemProxy(draft: ProxyDraft, proxy: {
  protocol: ProxyProtocol
  host: string
  port: number
  username: string
  password: string
}): ProxyDraft {
  return {
    ...draft,
    mode: 'custom',
    protocol: proxy.protocol,
    host: proxy.host,
    port: String(proxy.port),
    username: proxy.username,
    password: proxy.password,
    nonDirect: false,
  }
}

/**
 * 轮询档当前会用到哪些条目：与后端 `proxy_rotate::candidate_ids` 同口径
 * （「全部」= 池里启用的条目；指定档 = 表单里选的那些）。
 */
export function rotateCandidateIds(draft: ProxyDraft, pool: ReadonlyArray<ProxyPoolLike>): string[] {
  if (draft.rotateAll) {
    return pool.filter(item => item.enabled !== false && !item.resolveError).map(item => item.id)
  }
  return [...new Set(draft.rotateIds)]
}

/** 轮询档只对 OpenCode Zen 免费档开放（后端 PATCH 校验同口径）；已有 rotate 配置时保留可编辑。 */
export function isOpencodeZenProvider(
  provider: { baseUrl?: string; clientEmulation?: string } | null | undefined,
  accountBaseUrl?: string,
): boolean {
  if (!provider || provider.clientEmulation !== 'opencode') return false
  const override = typeof accountBaseUrl === 'string' ? accountBaseUrl.trim() : ''
  const base = (override || String(provider.baseUrl || '')).trim().replace(/\/+$/, '').toLowerCase()
  if (!base) return false
  return base !== 'https://opencode.ai/zen/go/v1'
}

export function supportsProxyRotate(
  provider: { baseUrl?: string; clientEmulation?: string } | null | undefined,
  accountBaseUrl: string | undefined,
  currentSource: string,
): boolean {
  return currentSource === 'rotate' || isOpencodeZenProvider(provider, accountBaseUrl)
}

export type ProxyTestResultLike = {
  success?: boolean
  status?: number | string | null
  ip?: string
  durationMs?: number
  error?: string
}

export function proxyTestSucceeded(result: ProxyTestResultLike | null | undefined): boolean {
  if (!result?.success) return false
  if (result.status === undefined || result.status === null || result.status === '') return true
  const status = Number(result.status)
  return Number.isFinite(status) && status >= 200 && status < 300
}

export function proxyTestFailureText(result: ProxyTestResultLike | null | undefined): string {
  if (result?.error) return String(result.error)
  if (result?.status) return `HTTP ${String(result.status)}`
  return ''
}

export function poolItemLabel(item: ProxyPoolLike): string {
  if (item.name) return item.name
  return `${item.protocol || 'http'}://${item.host || ''}:${item.port ?? ''}`
}

export function clashOptionLabel(option: ClashOptionLike): string {
  const base = `${option.name || option.uid || ''} :${option.port ?? ''}`
  return base
    + (option.profileActive === false ? ` (${t('其他订阅')})` : '')
    + (option.enabled === false ? ` (${t('已禁用')})` : '')
}

/** 保存前做一次本地连通性测试的入参：系统/直连无需 payload。 */
export function testRequestForDraft(draft: ProxyDraft):
  | { kind: 'payload'; proxy: ProxyPayload }
  | { kind: 'pool'; id: string }
  | { kind: 'rotate'; ids: string[] }
  | { kind: 'error'; error: ProxyReadError } {
  if (draft.mode === 'pool') {
    if (!draft.proxyId.trim()) return { kind: 'error', error: 'proxy_pool_required' }
    return { kind: 'pool', id: draft.proxyId.trim() }
  }
  if (draft.mode === 'rotate') {
    if (draft.rotateAll) return { kind: 'rotate', ids: [] }
    return { kind: 'rotate', ids: [...new Set(draft.rotateIds)] }
  }
  const parsed = readProxyDraft(draft)
  if (!parsed.ok) return { kind: 'error', error: parsed.error }
  return { kind: 'payload', proxy: parsed.value }
}
