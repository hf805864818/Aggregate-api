import { t } from './i18n'

/* ─── 代理池数据形状（对齐 server/api/proxies.rs 与桌面 proxies-state.ts） ─── */

export type ProxyService = 'update'

export type ProxyUsageAccount = {
  id?: string
  name?: string
  provider?: string
  providerLabel?: string
  enabled?: boolean
}

export type ProxyTestRecord = {
  success?: boolean
  ip?: string
  durationMs?: number
  at?: number
  error?: string | null
}

export type ProxyPoolItem = {
  id: string
  name: string
  source: string
  enabled: boolean
  sourceEnabled?: boolean
  localDisabled?: boolean
  deletable?: boolean
  listenerUid?: string
  protocol: string
  host: string
  port: number | null
  username?: string
  password?: string
  nonDirect?: boolean
  createdAt?: number
  updatedAt?: number
  lastTest?: ProxyTestRecord | null
  resolved?: { protocol?: string; host?: string; port?: number | null; label?: string } | null
  resolveError?: string | null
  usedBy?: ProxyUsageAccount[]
  usedByServices?: ProxyService[] | string[]
  [key: string]: unknown
}

export type ProxyImportDraft = {
  name: string
  protocol: 'http' | 'socks5'
  host: string
  port: number
  username: string
  password: string
  nonDirect: boolean
  enabled: boolean
}

export type ProxyImportReport = {
  added: Array<{ index: number; id: string }>
  duplicates: number[]
  errors: Array<{ index: number; error: string }>
}

export type ProxyImportIssue = { line: number; error: string }

export type ProxyPoolPayload = {
  items?: ProxyPoolItem[]
  removed?: string
  updateProxyReset?: boolean
  updateProxyResetSaved?: boolean
  changes?: number
  syncError?: string | null
  imported?: ProxyImportReport
  name?: string
  enabled?: boolean
  clash?: unknown
}

export type ProxyTestResult = {
  success?: boolean
  status?: number | string | null
  ip?: string
  durationMs?: number
  error?: string
  /** 结果没能落库时的原因（测试结论仍然有效） */
  saveError?: string
  items?: ProxyPoolItem[]
  proxy?: unknown
}

export type ProxySettings = {
  testUrl?: string
  defaults?: { testUrl?: string }
}

export type ProxyWritePayload = {
  name: string
  source: 'manual'
  protocol: 'http' | 'socks5'
  host: string
  port: number
  username: string
  password: string
  enabled: boolean
  nonDirect: boolean
}

export type ProxyTestDraft = {
  source: 'custom'
  protocol: 'http' | 'socks5'
  host: string
  port: number
  username: string
  password: string
  nonDirect: boolean
}

export type ProxyDraft = {
  name: string
  protocol: 'http' | 'socks5'
  host: string
  port: string
  username: string
  password: string
  useAuth: boolean
  nonDirect: boolean
  enabled: boolean
}

export type ProxyItemState = 'ok' | 'fail' | 'none' | 'off'
export type ProxyStatusFilter = 'all' | 'ok' | 'fail' | 'none' | 'off'
export type ProxyProtocolFilter = 'all' | 'http' | 'socks5'

export type ProxyPoolFilter = {
  keyword: string
  protocol: ProxyProtocolFilter
  status: ProxyStatusFilter
}

export const PROXY_IMPORT_LIMIT = 500
export const PROXY_TEST_URL_MAX_LENGTH = 2048

/* ─── 基础工具 ─────────────────────────────────────────────── */

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).length
}

function bracketedHost(host: string): string {
  return host.includes(':') && !host.startsWith('[') ? `[${host}]` : host
}

/** 耗时文案：`2300` → `2.3s`，`230` → `230ms`（与桌面 proxies-state 同口径） */
export function durationText(value: unknown): string {
  const ms = Number(value)
  if (!Number.isFinite(ms) || ms < 0) return ''
  return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`
}

/** 主机归一化：与桌面 ui-shared/proxy-import.ts 的 proxyHost 同一口径 */
export function normalizeProxyHost(value: string): string {
  const host = value.trim()
  if (!host) throw new Error(t('请填写代理主机地址'))
  if (/[\s\u0000-\u001f/@?#\\%]/.test(host) || host.length > 255) {
    throw new Error(t('代理主机只能填写域名或 IP 地址，不能包含协议、端口或路径'))
  }
  const formatted = bracketedHost(host)
  try {
    const parsed = new URL(`http://${formatted}:1`)
    if (!parsed.hostname || parsed.port !== '1' || parsed.username || parsed.password) throw new Error()
    return parsed.hostname.replace(/^\[|\]$/g, '')
  } catch {
    throw new Error(t('代理主机地址无效'))
  }
}

/** 条目地址：优先解析后的出口，其次条目本身；对齐桌面 poolItemAddress */
export function proxyItemAddress(item: ProxyPoolItem): string {
  const proxy = item.resolved || item
  if (proxy.protocol && proxy.host && proxy.port) {
    return `${String(proxy.protocol).toLowerCase()}://${bracketedHost(String(proxy.host))}:${proxy.port}`
  }
  return item.resolved?.label || ''
}

/** 草稿 / 导入条目的地址文案 */
export function proxyAddress(proxy: Pick<ProxyImportDraft, 'protocol' | 'host' | 'port'>): string {
  return `${proxy.protocol}://${bracketedHost(proxy.host)}:${proxy.port}`
}

export function proxyDisplayName(item: Pick<ProxyPoolItem, 'name' | 'id'>, fallback = ''): string {
  return item.name || item.id || fallback
}

export function proxyItemName(item: Pick<ProxyPoolItem, 'name' | 'id'> | null | undefined): string {
  return String(item?.name || item?.id || '')
}

/** 头像等场景的协议名：HTTP / SOCKS5（固定叫法，不进词典） */
export function proxyProtocolLabel(protocol: string | null | undefined): string {
  return String(protocol || '').toLowerCase() === 'socks5' ? 'SOCKS5' : 'HTTP'
}

/* ─── 状态、汇总、筛选 ─────────────────────────────────────── */

export function proxyItemState(item: ProxyPoolItem): ProxyItemState {
  if (item.enabled === false) return 'off'
  if (item.resolveError) return 'fail'
  if (!item.lastTest?.at) return 'none'
  return item.lastTest.success ? 'ok' : 'fail'
}

export type ProxyPoolSummary = {
  total: number
  active: number
  invalid: number
}

export function proxyPoolSummary(items: ProxyPoolItem[]): ProxyPoolSummary {
  let active = 0
  let invalid = 0
  for (const item of items) {
    if (item.enabled === false) continue
    if (item.resolveError) invalid += 1
    else active += 1
  }
  return { total: items.length, active, invalid }
}

export function proxySummaryText(summary: ProxyPoolSummary): string {
  return summary.invalid > 0
    ? t('已启用 {n} 个 · {invalid} 个失效', { n: summary.active, invalid: summary.invalid })
    : t('已启用 {n} 个', { n: summary.active })
}

export function proxyStatusCounts(items: ProxyPoolItem[]): Record<ProxyStatusFilter, number> {
  const counts: Record<ProxyStatusFilter, number> = { all: items.length, ok: 0, fail: 0, none: 0, off: 0 }
  for (const item of items) counts[proxyItemState(item)] += 1
  return counts
}

export function filterProxyItems(items: ProxyPoolItem[], filter: ProxyPoolFilter): ProxyPoolItem[] {
  const query = filter.keyword.trim().toLowerCase()
  return items.filter(item => {
    const protocol = String(item.resolved?.protocol || item.protocol || '').toLowerCase()
    if (filter.protocol !== 'all' && protocol !== filter.protocol) return false
    if (filter.status !== 'all' && proxyItemState(item) !== filter.status) return false
    if (!query) return true
    const haystack = [
      item.name,
      proxyItemAddress(item),
      item.host,
      item.protocol,
      item.port,
      item.resolveError,
    ]
      .join(' ')
      .toLowerCase()
    return haystack.includes(query)
  })
}

/* ─── 权限判定（编辑 / 删除 / 启用） ───────────────────────── */

export function canEditProxyItem(item: Pick<ProxyPoolItem, 'source'>): boolean {
  return item.source !== 'clash'
}

export function canRemoveProxyItem(item: Pick<ProxyPoolItem, 'source' | 'deletable'>): boolean {
  return typeof item.deletable === 'boolean' ? item.deletable : item.source !== 'clash'
}

export function canToggleProxyItem(item: Pick<ProxyPoolItem, 'source' | 'sourceEnabled'>): boolean {
  return !(item.source === 'clash' && item.sourceEnabled === false)
}

export function proxyToggleHint(item: Pick<ProxyPoolItem, 'source' | 'sourceEnabled' | 'deletable'>): string {
  if (item.source !== 'clash') return ''
  if (item.sourceEnabled === false) return t('这条在 EasyClash 里是停用的，本页启用不生效 —— 到 EasyClash 里打开它')
  if (canRemoveProxyItem(item)) return t('未检测到对应的 EasyClash 端口；可关闭开关或直接删除清理')
  return t('禁用后本端不再用它（引用它的账号回退直连）；端口在 EasyClash 侧，不受影响')
}

/* ─── 用量归属 ─────────────────────────────────────────────── */

export function proxyServiceLabels(item: Pick<ProxyPoolItem, 'usedByServices'>): string[] {
  return [...new Set(item.usedByServices || [])]
    .filter(service => service === 'update')
    .map(() => t('软件 / 插件更新'))
}

export function formatProxyUsageAccount(entry: ProxyUsageAccount): string {
  const accountName = entry.name || entry.id || ''
  const provider = entry.providerLabel || entry.provider || ''
  return provider && accountName ? `${provider} · ${accountName}` : accountName || provider
}

export function proxyUsageHasAny(item: Pick<ProxyPoolItem, 'usedBy' | 'usedByServices'>): boolean {
  return Boolean(item.usedBy?.length || item.usedByServices?.length)
}

export function proxyUsageAccountSummary(item: Pick<ProxyPoolItem, 'usedBy'>): string {
  return (item.usedBy || []).map(formatProxyUsageAccount).filter(Boolean).join(t('、'))
}

/* ─── 表单草稿与校验 ───────────────────────────────────────── */

export function emptyProxyDraft(): ProxyDraft {
  return {
    name: '',
    protocol: 'http',
    host: '',
    port: '',
    username: '',
    password: '',
    useAuth: false,
    nonDirect: false,
    enabled: true,
  }
}

export function draftFromProxyItem(item: ProxyPoolItem): ProxyDraft {
  return {
    name: item.name || '',
    protocol: item.protocol === 'socks5' ? 'socks5' : 'http',
    host: item.host || '',
    port: item.port ? String(item.port) : '',
    username: item.username || '',
    password: item.password || '',
    useAuth: Boolean(item.username || item.password),
    nonDirect: item.nonDirect === true,
    enabled: item.enabled !== false,
  }
}

/** 表单 → 归一化提交对象；形状非法时返回一句面向用户的错误 */
export function validateProxyDraft(draft: ProxyDraft): { payload: ProxyWritePayload } | { error: string } {
  const name = draft.name.trim()
  if (!name) return { error: t('请填写代理名称') }
  if ([...name].length > 60) return { error: t('代理名称不能超过 60 个字符') }
  if (!draft.useAuth) {
    // 未启用认证：不校验也不提交凭据
  } else if ([...draft.username.trim()].length > 200 || [...draft.password].length > 200) {
    return { error: t('代理账号和密码不能超过 200 个字符') }
  }
  const protocol: 'http' | 'socks5' = draft.protocol === 'socks5' ? 'socks5' : 'http'
  const username = draft.useAuth ? draft.username.trim() : ''
  const password = draft.useAuth ? draft.password : ''
  if (
    draft.useAuth
    && protocol === 'socks5'
    && (utf8Bytes(username) > 255 || utf8Bytes(password) > 255)
  ) {
    return { error: t('SOCKS5 用户名和密码不能超过 255 字节') }
  }
  let host: string
  try {
    host = normalizeProxyHost(draft.host)
  } catch (error) {
    return { error: errorMessage(error) }
  }
  const port = Number(draft.port)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { error: t('代理端口必须是 1-65535 的整数') }
  }
  return {
    payload: {
      name,
      source: 'manual',
      protocol,
      host,
      port,
      username,
      password,
      enabled: draft.enabled !== false,
      nonDirect: draft.nonDirect === true,
    },
  }
}

/** 测试未保存的草稿：先按保存校验，再转成 `/api/proxies/test` 的 `{ proxy }` 形状 */
export function buildProxyTestPayload(draft: ProxyDraft): { proxy: ProxyTestDraft } | { error: string } {
  const checked = validateProxyDraft(draft)
  if ('error' in checked) return checked
  const { payload } = checked
  return {
    proxy: {
      source: 'custom',
      protocol: payload.protocol,
      host: payload.host,
      port: payload.port,
      username: payload.username,
      password: payload.password,
      nonDirect: payload.nonDirect,
    },
  }
}

/* ─── 连通性测试设置 ───────────────────────────────────────── */

export function validateProxyTestUrl(value: string): { value: string } | { error: string } {
  const url = value.trim()
  if (!url) return { value: '' }
  if (!/^https?:\/\//i.test(url)) return { error: t('测试网址要以 http:// 或 https:// 开头') }
  try {
    const parsed = new URL(url)
    if (!parsed.hostname) return { error: t('测试网址无效') }
  } catch {
    return { error: t('测试网址无效') }
  }
  if ([...url].length > PROXY_TEST_URL_MAX_LENGTH) return { error: t('测试网址过长') }
  return { value: url }
}

/* ─── 批量导入（逐条对齐桌面 ui-shared/proxy-import.ts） ──── */

type Translate = (key: string, values?: Record<string, string | number>) => string

export function proxyImportIdentity(proxy: ProxyImportDraft): string {
  return JSON.stringify([
    proxy.protocol,
    proxy.host.toLowerCase(),
    proxy.port,
    proxy.username,
    proxy.password,
    proxy.nonDirect,
  ])
}

function parseImportLine(raw: string, nonDirect: boolean, tr: Translate): ProxyImportDraft {
  let line = raw.trim()
  let name = ''
  const remark = /\{([^{}]*)\}$/.exec(line)
  if (remark) {
    name = remark[1].trim()
    line = line.slice(0, remark.index).trim()
  }
  // 刷新链接不是代理地址的一部分；导入时忽略，不自动访问。
  line = line.replace(/\[https?:\/\/[^\]]*\]$/i, '').trim()
  const scheme = /^([a-z][a-z\d+.-]*):\/\//i.exec(line)
  const protocol = scheme ? scheme[1].toLowerCase() : 'http'
  if (protocol !== 'http' && protocol !== 'socks5') throw new Error(tr('代理协议只支持 HTTP 或 SOCKS5'))
  if (scheme) line = line.slice(scheme[0].length)
  let username = ''
  let password = ''
  const legacy = /^(\[[^\]]+\]|[^:@]+):(\d+):([^:]*):(.*)$/.exec(line)
  if (legacy) {
    username = legacy[3]
    password = legacy[4]
    line = `${legacy[1]}:${legacy[2]}`
  }
  const at = legacy ? -1 : line.lastIndexOf('@')
  const decode = (text: string): string => {
    try {
      return decodeURIComponent(text)
    } catch {
      throw new Error(tr('代理账号或密码的 URL 编码无效'))
    }
  }
  if (at !== -1) {
    const auth = line.slice(0, at)
    const colon = auth.indexOf(':')
    username = decode(colon === -1 ? auth : auth.slice(0, colon))
    password = colon === -1 ? '' : decode(auth.slice(colon + 1))
    line = line.slice(at + 1)
  }
  const match = /^(\[[^\]]+\]|[^:]+):(\d+)\/?$/.exec(line)
  if (!match) throw new Error(tr('代理格式无效，请按示例填写'))
  let host: string
  try {
    host = normalizeProxyHost(match[1])
  } catch (error) {
    // 桌面 proxyHost 的错误经 tr 转出；这里复用同一套文案
    throw new Error(tr(errorMessage(error)))
  }
  const port = Number(match[2])
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(tr('代理端口必须是 1-65535 的整数'))
  }
  if ([...username].length > 200 || [...password].length > 200) {
    throw new Error(tr('代理账号和密码不能超过 200 个字符'))
  }
  if (
    protocol === 'socks5'
    && (new TextEncoder().encode(username).length > 255 || new TextEncoder().encode(password).length > 255)
  ) {
    throw new Error(tr('SOCKS5 用户名和密码不能超过 255 字节'))
  }
  if ([...name].length > 60) throw new Error(tr('代理名称不能超过 60 个字符'))
  const draft: ProxyImportDraft = {
    name,
    protocol,
    host,
    port,
    username,
    password,
    nonDirect,
    enabled: true,
  }
  if (!name) draft.name = [...proxyAddress(draft)].slice(0, 60).join('')
  return draft
}

export function parseProxyList(
  text: string,
  nonDirect: boolean,
  existing: ProxyImportDraft[],
  tr: Translate = t,
): {
  items: ProxyImportDraft[]
  issues: ProxyImportIssue[]
  remaining: string
  duplicates: number
} {
  const items: ProxyImportDraft[] = []
  const issues: ProxyImportIssue[] = []
  const remaining: string[] = []
  const seen = new Set(existing.map(proxyImportIdentity))
  let duplicates = 0
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    if (!raw.trim()) continue
    try {
      const proxy = parseImportLine(raw, nonDirect, tr)
      const key = proxyImportIdentity(proxy)
      if (seen.has(key)) {
        duplicates += 1
        continue
      }
      if (existing.length + items.length >= PROXY_IMPORT_LIMIT) {
        throw new Error(tr('每次最多添加 {n} 条代理', { n: PROXY_IMPORT_LIMIT }))
      }
      seen.add(key)
      items.push(proxy)
    } catch (error) {
      remaining.push(raw)
      issues.push({ line: index + 1, error: errorMessage(error) })
    }
  }
  return { items, issues, remaining: remaining.join('\n'), duplicates }
}

export function batchImportReport(report: ProxyImportReport | undefined): ProxyImportReport {
  return {
    added: Array.isArray(report?.added) ? report.added : [],
    duplicates: Array.isArray(report?.duplicates) ? report.duplicates : [],
    errors: Array.isArray(report?.errors) ? report.errors : [],
  }
}

export function batchAddSummary(report: ProxyImportReport): { text: string; tone: 'success' | 'danger' } {
  const normalized = batchImportReport(report)
  const failed = normalized.errors.length
  return {
    tone: failed ? 'danger' : 'success',
    text: t('批量添加完成：新增 {added} 条，重复 {duplicates} 条，失败 {failed} 条', {
      added: normalized.added.length,
      duplicates: normalized.duplicates.length,
      failed,
    }),
  }
}

/* ─── 操作结果文案（与桌面 proxies-state 同口径） ─────────── */

export function testResultMessage(
  name: string,
  result: ProxyTestResult,
): { text: string; tone: 'success' | 'danger' } {
  if (result.success) {
    const suffix = durationText(result.durationMs)
    return {
      tone: 'success',
      text: t('✅ 「{name}」出口可用{ip}{took}', {
        name,
        ip: result.ip ? t('　出口 IP {ip}', { ip: result.ip }) : '',
        took: suffix ? `　${suffix}` : '',
      }),
    }
  }
  return {
    tone: 'danger',
    text: t('❌ 「{name}」{error}', { name, error: result.error || t('连接失败') }),
  }
}

export function batchTestSummary(
  ok: number,
  failed: number,
  total: number,
): { text: string; tone: 'success' | 'danger' } {
  if (failed) {
    return {
      tone: 'danger',
      text: t('批量测试完成：{ok} 个可用、{failed} 个失败（共 {total} 个）', { ok, failed, total }),
    }
  }
  return {
    tone: 'success',
    text: `✅ ${t('批量测试完成：{ok} 个可用（共 {total} 个）', { ok, total })}`,
  }
}

export function syncResultMessage(data: ProxyPoolPayload): { text: string; tone: 'success' | 'danger' | 'info' } {
  if (data.syncError) {
    return { tone: 'danger', text: t('没能同步：{reason}', { reason: data.syncError }) }
  }
  if (data.changes) {
    return {
      tone: 'success',
      text: t('✅ 已同步 EasyClash 出口（{n} 项变更）', { n: data.changes }),
    }
  }
  return { tone: 'info', text: t('已是最新，没有需要同步的变更') }
}

export function removeResultMessage(name: string, data: ProxyPoolPayload | null | undefined): string {
  if (data?.updateProxyReset && data.updateProxyResetSaved === false) {
    return t('已删除「{name}」；更新出网线路已切回默认线路，但写入磁盘失败', { name })
  }
  if (data?.updateProxyReset) {
    return t('已删除「{name}」，更新出网线路已恢复为默认线路', { name })
  }
  return t('已删除「{name}」', { name })
}

/* ─── 删除影响与选择 ───────────────────────────────────────── */

export type ProxyDeleteImpact = {
  accountCount: number
  accountNames: string[]
  services: string[]
  usesUpdateService: boolean
  usedItemCount: number
}

export function proxyDeleteImpact(items: ProxyPoolItem[]): ProxyDeleteImpact {
  const accountNames: string[] = []
  let accountCount = 0
  let usedItemCount = 0
  const services = new Set<string>()
  let usesUpdateService = false
  for (const item of items) {
    const used = item.usedBy || []
    if (used.length || item.usedByServices?.length) usedItemCount += 1
    accountCount += used.length
    for (const entry of used) {
      const name = String(entry.name || entry.id || '').trim()
      if (name && !accountNames.includes(name)) accountNames.push(name)
    }
    for (const service of item.usedByServices || []) {
      if (service === 'update') {
        usesUpdateService = true
        services.add(t('软件 / 插件更新'))
      }
    }
  }
  return { accountCount, accountNames, services: [...services], usesUpdateService, usedItemCount }
}

export function splitRemovable(items: ProxyPoolItem[]): { deletable: ProxyPoolItem[]; skipped: number } {
  const deletable = items.filter(canRemoveProxyItem)
  return { deletable, skipped: items.length - deletable.length }
}
