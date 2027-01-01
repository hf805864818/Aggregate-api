import { apiCall } from './client'
import { watchClaimVerification } from './claim-verification'
import { locale } from './i18n'
import type { UsageQueryRow } from '../../../ui-shared/usage-query-state'
import type { UsageQueryStart, UsageQueryTask } from '../../../ui-shared/usage-query-task'
import type { UsageQuerySettings } from '../../../ui-shared/usage-query-settings'
import type { MaintenanceDetail, WarmupConfigPayload, WarmupWindowTarget } from '../../../ui-shared/maintenance-types'
import type { HiddenAccountsSummary } from '../../../ui-shared/plugins'
import type { PluginStartupSnapshot } from '../../../ui-shared/plugin-startup'
import type { AccountSorting as SharedAccountSorting } from '../../../ui-shared/account-sorting'
import type {
  CodexClientStatus,
  CodexSwitchPayload,
  CodexSwitchResult,
  ConsumeResetCreditResult,
  ResetCreditsReport,
} from './account-insights'
import type {
  BalanceQueryPublic,
  RevealCredentialsPayload,
  RevealCredentialsResponse,
} from './account-credentials'
import type {
  AccountSortRule,
  AccountSorting,
  ProviderGroupsSettings,
} from './accounts-groups'
import type {
  LimiterGroup,
  LimiterRule,
  LimiterSnapshot,
} from './account-limiter'
import type {
  FingerprintAnalyzeResponse,
  FingerprintChallenge,
  FingerprintRefreshResponse,
  FingerprintStatusResponse,
} from './models-fingerprint'
import type { CreditExpirySummary } from '../../../ui-shared/credit-expiry'

/* ─── 会话与账号 ─────────────────────────────────────────── */

export type AccountFeatureFlags = {
  usage?: boolean
  usageDetail?: boolean
  creditDetail?: boolean
  creditExpiry?: boolean
  [key: string]: unknown
}

export type ProviderSummary = {
  id?: string
  label?: string
  count?: number
  category?: 'agent' | 'web'
  source?: 'builtin' | 'plugin'
  loginAvailable?: boolean
  userAgentOverridable?: boolean
}

export type RateLimitInfo = {
  status?: number | string
  code?: string | number
  resetAt?: number
  kind?: string
  message?: string
}

export type Account = {
  id: string
  detailsLoaded?: boolean
  provider?: string
  name?: string
  displayName?: string
  nameCustom?: boolean
  nickname?: string
  email?: string
  enabled?: boolean
  available?: boolean
  hasCredentials?: boolean
  priority?: number
  edition?: string
  editionLabel?: string
  tokenExpiresAt?: number
  expiresAt?: number
  hasAccessToken?: boolean
  accessTokenExpiresAt?: number | null
  hasRefreshToken?: boolean
  refreshTokenLongLived?: boolean
  refreshExpiresAt?: number | null
  refreshTokenExpiresAt?: number | null
  canRefresh?: boolean
  needsRelogin?: boolean
  needsReloginReason?: string
  isGuest?: boolean
  rateLimits?: Record<string, RateLimitInfo>
  routingCooldowns?: Record<string, RateLimitInfo>
  providerCooldown?: RateLimitInfo
  breakerUntil?: number
  breakerFailures?: number
  upstreamCooldownUntil?: number | null
  upstreamBlockedReason?: string
  claimPlans?: Record<string, unknown>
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
  /** 失败后是否允许换号（默认 true）。 */
  allowRouteSkip?: boolean
  /** Codex 推理速度档位覆盖：'' 跟随默认 / default / priority / ultrafast。 */
  codexServiceTier?: string
  /** 账号级 User-Agent 覆盖（空串 = 使用提供商默认）。 */
  userAgent?: string
  /** 服务端声明该账号的提供商是否允许覆盖 User-Agent。 */
  userAgentOverridable?: boolean
  /** 自定义账号的 Base URL 覆盖。 */
  baseUrl?: string | null
  maxConcurrent?: number
  maxRpm?: number
  rpmWaitSeconds?: number
  usageQuery?: Partial<UsageQuerySettings>
  /** 限制器（服务端公开形态恒为数组；字段模型与桌面 accounts-limiter-types.ts 一致）。 */
  limiterGroups?: LimiterGroup[]
  /** 旧版限制规则（兼容字段，新界面读写 limiterGroups）。 */
  limiters?: LimiterRule[]
  /** 服务端快照注入的「当前是否被限制」标记。 */
  listLimited?: boolean
  /** 桌面端专用账号：明文凭证不可通过 reveal-credentials 查看（界面隐藏入口）。 */
  desktop?: boolean
  /** 自定义账号：是否已有 API Key（原值永不回显）。 */
  hasApiKey?: boolean
  /** 自定义账号：显式声明上游无需鉴权。 */
  noAuth?: boolean
  /** CatPaw：是否已配置余额查询凭证（原值永不回显）。 */
  hasBalanceToken?: boolean
  /** 自定义账号登记了余额方案时出现：方案 id + 非密字段 + 密字段 has* 标记。 */
  balanceQuery?: BalanceQueryPublic
  /** ZCode：当前「使用套餐」通道（coding-plan / start-plan）。 */
  zcodePlan?: string
  /** ZCode：是否具备套餐登录态（jwt）。 */
  canClaim?: boolean
  tokenTail?: string
  [key: string]: unknown
}

export type AccountListSummary = {
  total?: number
  enabled?: number
  disabled?: number
  available?: number
  limited?: number
  rateLimited?: number
  needsRelogin?: number
}

export type SessionPayload = {
  health?: {
    upstreamConfigured?: boolean
    upstreamBaseUrl?: string | null
    authSource?: string | null
    unavailableReason?: string | null
  }
  accounts?: {
    currentAccountId?: string | null
    currentAccountIds?: Record<string, string | null>
    accounts?: Account[]
    total?: number
    summary?: AccountListSummary
    hiddenAccounts?: HiddenAccountsSummary
    sorting?: SharedAccountSorting
    providerIcons?: Record<string, string>
    providers?: ProviderSummary[]
  }
  providerIcons?: Record<string, string>
  /** 插件申报的账号能力表（provider id → 能力位），用于与桌面同口径判断是否支持余额查询等。 */
  providerIconsRev?: string
  providerIconsUnchanged?: boolean
  accountFeatures?: Record<string, AccountFeatureFlags>
  claimVerificationProviders?: string[]
  accountVerificationProviders?: string[]
  lastRequestModel?: string | null
  routedAccountId?: string | null
  defaultModel?: string | null
  proxies?: { optionCount?: number; clashAvailable?: boolean; clashError?: string | null }
  models?: Array<{ id?: string; name?: string; provider?: string; providerLabel?: string }>
}

export function fetchSession(
  signal?: AbortSignal,
  options?: { accountsIndex?: boolean; iconsRev?: string; quiet?: boolean },
): Promise<SessionPayload> {
  const params = new URLSearchParams()
  if (options?.accountsIndex !== false) params.set('accounts', 'index')
  if (options?.iconsRev) params.set('iconsRev', options.iconsRev)
  const qs = params.toString()
  return apiCall<SessionPayload>(qs ? `/api/session?${qs}` : '/api/session', { signal, quiet: options?.quiet })
}

export function fetchAccounts(signal?: AbortSignal): Promise<{
  accounts?: Account[]
  providers?: ProviderSummary[]
  currentAccountId?: string | null
  currentAccountIds?: Record<string, string | null>
  hiddenAccounts?: HiddenAccountsSummary
  sorting?: SharedAccountSorting
}> {
  return apiCall('/api/accounts', { signal })
}

/** N-05：此刻正在使用每个账号的下游请求数（实时 in-flight，进程内计数）。 */
export function fetchAccountConnections(signal?: AbortSignal): Promise<{ counts?: Record<string, number> }> {
  return apiCall<{ counts?: Record<string, number> }>('/api/accounts/connections', { signal })
}

/** N-05：整队重排（分组模式 `{ queue: [id, …] }`，必须是全部可见账号的一个排列）。 */
export function reorderAccounts(queue: string[]): Promise<{ ok?: boolean; changed?: number }> {
  return apiCall<{ ok?: boolean; changed?: number }>('/api/accounts/reorder', {
    method: 'POST',
    body: { queue },
  })
}

/** N-06：移除已下线（改用 API 模板）提供商的旧账号。 */
export function removeRetiredAccounts(provider: string): Promise<{ removed?: number }> {
  return apiCall<{ removed?: number }>('/api/accounts/retired/remove', {
    method: 'POST',
    body: { provider },
  })
}

/** N-06：插件启动态快照（实时刷新隐藏账号原因）。 */
export function fetchPluginStartup(signal?: AbortSignal): Promise<PluginStartupSnapshot> {
  return apiCall<PluginStartupSnapshot>('/api/plugins/startup', { signal, quiet: true })
}

/* ─── Codex 切号 / 重置卡（S-127 / S-128） ─────────────────── */

export function fetchCodexSwitchStatus(
  codexHome?: string,
  signal?: AbortSignal,
): Promise<CodexClientStatus> {
  const query = codexHome && codexHome.trim()
    ? `?codexHome=${encodeURIComponent(codexHome.trim())}`
    : ''
  return apiCall<CodexClientStatus>(`/api/accounts/codex-switch/status${query}`, { signal })
}

export function switchCodexAccount(id: string, payload: CodexSwitchPayload): Promise<CodexSwitchResult> {
  return apiCall<CodexSwitchResult>(`/api/accounts/${encodeURIComponent(id)}/codex-switch`, {
    method: 'POST',
    body: payload,
  })
}

export function fetchCodexResetCredits(id: string, signal?: AbortSignal): Promise<ResetCreditsReport> {
  return apiCall<ResetCreditsReport>(`/api/accounts/${encodeURIComponent(id)}/codex-reset-credits`, {
    signal,
  })
}

export function consumeCodexResetCredit(
  id: string,
  creditId: string,
): Promise<ConsumeResetCreditResult> {
  return apiCall<ConsumeResetCreditResult>(
    `/api/accounts/${encodeURIComponent(id)}/codex-reset-credits/consume`,
    { method: 'POST', body: { creditId, confirm: true } },
  )
}

/**
 * 现拉一份提供商摘要（`GET /api/accounts?view=index` 的 `providers`）。
 *
 * ── 为什么不复用 `/api/session` ───────────────────────────────
 * 那条会把账号、模型目录、图标一起重算，而「添加账号」只想知道「此刻有哪些家
 * 能选」。`view=index` 是服务端给账号页首屏用的轻量视图（账号按索引投影），
 * 同样带 `providers`，代价小得多。
 *
 * ── 为什么需要这一发 ────────────────────────────────────────
 * 首屏那份 `session.accounts.providers` 可能早于插件加载完成：那时刚装的家还
 * 没登记，或者 `loginAvailable` 还是 false。只看它，用户装好插件、插件已启用，
 * 下拉里却只有内置那几家（手机端实测就是这个现象）。打开抽屉时现拉一次，
 * 才能拿到「插件已经 ready」的现状。
 */
export function fetchProviderSummary(signal?: AbortSignal): Promise<ProviderSummary[]> {
  return apiCall<{ providers?: ProviderSummary[] }>('/api/accounts?view=index', { signal })
    .then(payload => (Array.isArray(payload?.providers) ? payload.providers : []))
}

export function fetchAccount(id: string, signal?: AbortSignal): Promise<Account> {
  return apiCall(`/api/accounts/${encodeURIComponent(id)}`, { signal })
}

export function revealAccountCredentials(
  id: string,
  payload: RevealCredentialsPayload,
  signal?: AbortSignal,
): Promise<RevealCredentialsResponse> {
  return apiCall(`/api/accounts/${encodeURIComponent(id)}/reveal-credentials`, {
    method: 'POST',
    body: payload,
    signal,
  })
}

export function setAccountEnabled(id: string, enabled: boolean): Promise<unknown> {
  return apiCall(`/api/accounts/${encodeURIComponent(id)}`, { method: 'PATCH', body: { enabled } })
}

export type AccountUpdateResult = {
  account?: Account
  changes?: string[]
  list?: unknown
}

export function updateAccountPatch(
  id: string,
  patch: {
    name?: string
    enabled?: boolean
    priority?: number
    proxy?: unknown
    maxConcurrent?: number
    maxRpm?: number
    rpmWaitSeconds?: number
    allowRouteSkip?: boolean
    codexServiceTier?: string
    userAgent?: string
    checkinEnabled?: boolean
    usageQuery?: UsageQuerySettings
    apiKey?: string | null
    noAuth?: boolean
    balanceToken?: string | null
    balanceQuery?: Record<string, string | null>
    zcodePlan?: string
    baseUrl?: string | null
    limiterGroups?: LimiterGroup[]
  },
): Promise<AccountUpdateResult> {
  return apiCall<AccountUpdateResult>(`/api/accounts/${encodeURIComponent(id)}`, { method: 'PATCH', body: patch })
}

/** 更新账号限制器条件组（PATCH /api/accounts/{id} { limiterGroups }）。 */
export function updateAccountLimiterGroups(
  id: string,
  limiterGroups: LimiterGroup[],
): Promise<AccountUpdateResult> {
  return updateAccountPatch(id, { limiterGroups })
}

export function deleteAccount(id: string): Promise<unknown> {
  return apiCall(`/api/accounts/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export type RefreshAccountResult = {
  refreshedId?: string
  list?: { accounts?: Account[] }
}

export function refreshAccount(id: string): Promise<RefreshAccountResult> {
  return apiCall('/api/accounts/refresh', { method: 'POST', body: { id } })
}

export function refreshExpiringAccounts(): Promise<unknown> {
  return apiCall('/api/accounts/refresh-expiring', { method: 'POST' })
}

export function promoteAccount(id: string): Promise<unknown> {
  return apiCall('/api/accounts/current', { method: 'POST', body: { id } })
}

export function clearAccountRateLimits(
  id: string,
  model?: string,
  includeProvider = true,
): Promise<unknown> {
  return apiCall(`/api/accounts/${encodeURIComponent(id)}/rate-limits/clear`, {
    method: 'POST',
    body: model ? { model } : { includeProvider },
  })
}

/* ─── 账号批量操作（POST /api/accounts/batch） ─────────────── */

/** 批量限制器动作枚举，与桌面 `BatchLimiterMode`、后端 `BatchLimiterMode::parse` 一致。 */
export type BatchLimiterMode = 'append' | 'replace' | 'enable' | 'disable' | 'clear'

/** 请求体形状与桌面 `BatchAccountsPayload`（accounts-shared.ts）逐字段一致。 */
export type BatchAccountsPayload = {
  action: string
  ids: string[]
  proxy?: unknown
  maxConcurrent?: number
  maxRpm?: number
  rpmWaitSeconds?: number
  codexServiceTier?: string
  usageQuery?: UsageQuerySettings
  limiterGroups?: LimiterGroup[]
  limiters?: LimiterRule[]
  limiterMode?: BatchLimiterMode
}

/** 回执形状与桌面 `BatchAccountsResult`（accounts-shared.ts）一致。 */
export type BatchAccountsResult = {
  action?: string
  ok?: Array<{ id?: string; name?: string; changes?: string[] }>
  removed?: Array<{ id?: string; name?: string }>
  failed?: Array<{ id?: string; name?: string; error?: string }>
  skipped?: Array<{ id?: string; name?: string; reason?: string }>
  list?: { accounts?: Account[]; [key: string]: unknown }
}

export function batchAccounts(payload: BatchAccountsPayload): Promise<BatchAccountsResult> {
  return apiCall<BatchAccountsResult>('/api/accounts/batch', { method: 'POST', body: payload })
}

/* ─── 账号预热（maintenance/warmup） ───────────────────────── */

export type ManualWarmupPayload = {
  accountIds: string[]
  targets?: Record<string, Record<string, string>>
  groupIds?: string[]
  onlyFullWindow: boolean
  windowTarget: WarmupWindowTarget
  prompt: string
}

export function fetchWarmupConfig(): Promise<WarmupConfigPayload> {
  return apiCall<WarmupConfigPayload>('/api/maintenance/warmup/config')
}

export function runManualWarmup(payload: ManualWarmupPayload): Promise<MaintenanceDetail> {
  return apiCall<MaintenanceDetail>('/api/maintenance/warmup/manual', { method: 'POST', body: payload })
}

export function fetchMaintenanceRecord(id: string): Promise<MaintenanceDetail> {
  return apiCall<MaintenanceDetail>(`/api/maintenance/records/${encodeURIComponent(id)}`)
}

/* ─── 账号余额与额度 ─────────────────────────────────────── */

/** 服务端把余额读数放在 `usage` 里；保留少量旧字段兼容老快照。 */
export type UsageRow = UsageQueryRow & {
  provider?: string
  ok?: boolean
  summary?: string | null
  balance?: string | number | null
  remaining?: string | number | null
  total?: string | number | null
  used?: string | number | null
  unit?: string | null
  percentUsed?: number | null
  updatedAt?: number | null
  items?: Array<{
    label?: string
    used?: string | number | null
    total?: string | number | null
    remaining?: string | number | null
    unit?: string | null
  }>
}

export type DailyBurnSample = {
  at: number
  kind: 'first' | 'burn' | 'gain' | 'reset' | 'unchanged'
  delta?: number
  balance: number
}

export type DailyBurnSummary = {
  status: 'normal' | 'sampling'
  used: number
  added: number
  resets: number
  unit: string
  firstAt: number
  firstBalance: number
  currentAt: number
  currentBalance: number
  samples?: DailyBurnSample[]
}

export type GroupDailyBurnSummary = {
  used: number
  counted: number
  sampling: number
  total: number
  unit: string
  lowEstimate: boolean
}

export type GroupRatioReading = {
  label: string
  percent: number | null
  unlimited: boolean
  shortWindow?: boolean
}

export type GroupBalanceData = {
  counted: number
  total: number
  sum: number | null
  unlimited: number
  unit: string
  failed: number
  verificationRequired?: number
  uncountable: number
  pending: number
  partial: number
  scope?: 'group' | 'filtered'
  additive: boolean
  ratio: {
    percent: number
    hasShortWindow: boolean
    adjusted: boolean
    windows: GroupRatioReading[]
  } | null
  expiring?: CreditExpirySummary
}

export type UsageSnapshot = LimiterSnapshot & {
  at?: number
  results?: UsageRow[]
  dailyBurn?: Record<string, unknown>
  dailyBurnRev?: number
  partial?: boolean
  [key: string]: unknown
  resultsRev?: string
  resultsUnchanged?: boolean
}

export function fetchUsageSnapshot(
  signal?: AbortSignal,
  ids?: string[],
  options?: { resultsRev?: string },
): Promise<UsageSnapshot> {
  const resultsRev = options?.resultsRev?.trim()
  if (ids) {
    return apiCall<UsageSnapshot>('/api/accounts/usage/snapshot', {
      method: 'POST',
      body: resultsRev ? { ids, resultsRev } : { ids },
      signal,
    })
  }
  const path = resultsRev
    ? `/api/accounts/usage/snapshot?resultsRev=${encodeURIComponent(resultsRev)}`
    : '/api/accounts/usage/snapshot'
  return apiCall<UsageSnapshot>(path, { signal })
}

export function fetchAccountUsage(id: string): Promise<{ results?: UsageRow[] }> {
  return apiCall<{ results?: UsageRow[] }>(`/api/accounts/usage?id=${encodeURIComponent(id)}`)
}

export function startUsageQuery(
  target?: string | string[],
  replace = true,
): Promise<UsageQueryStart> {
  if (Array.isArray(target)) {
    return apiCall<UsageQueryStart>('/api/accounts/usage/start', {
      method: 'POST',
      body: { ids: target, replace },
    })
  }
  return apiCall<UsageQueryStart>('/api/accounts/usage/start', {
    method: 'POST',
    body: { id: target || null, replace },
  })
}

export function cancelUsageQuery(
  id: string,
  requestId: string,
): Promise<{ cancelled?: boolean }> {
  return apiCall<{ cancelled?: boolean }>('/api/accounts/usage/cancel', {
    method: 'POST',
    body: { id, requestId },
  })
}

/* ─── 动态添加账号 ───────────────────────────────────────── */

import type {
  LoginQr,
  PluginCaptchaConfig,
  PluginCaptchaEngine,
} from '../../../ui-shared/plugin-captcha-frames'

export type DynamicLoginPromptOption = {
  value: string
  label: string
}

export type DynamicLoginField = {
  key?: string
  name?: string
  label?: string
  placeholder?: string
  type?: string
  secret?: boolean
  optional?: boolean
  required?: boolean
  description?: string
  hint?: string
  default?: string
  defaultValue?: string
  options?: DynamicLoginPromptOption[]
  when?: { key: string; op?: 'eq' | 'neq'; value: string }
}

export type SmsChallenge =
  | (PluginCaptchaConfig & { type: PluginCaptchaEngine })
  | { type: 'external'; url: string }

export type SmsConfig = {
  phoneLabel: string
  phonePlaceholder: string
  countryCodes: Array<{ value: string; label: string }>
  phoneMinLength: number
  phoneMaxLength: number
  codeMinLength: number
  codeMaxLength: number
  resendAfterSeconds: number
  expiresAfterSeconds: number
  challenge?: PluginCaptchaConfig & { type: Exclude<PluginCaptchaEngine, 'geetest'> }
}

export type DynamicLoginMethod = {
  methodIndex?: number
  index?: number
  id?: string
  type?: string
  kind?: string
  label?: string
  title?: string
  description?: string
  instructions?: string
  unavailableReason?: string
  localOnly?: boolean
  desktopOnly?: boolean
  embeddedOnly?: boolean
  manualCallback?: boolean
  callbackInput?: 'url' | 'code'
  /**
   * 浏览器打开方式（服务端 `session.rs` + `script/host/login.mjs`）：
   * none / external / embedded / choice / plugin。
   * `plugin` = 插件在网关机器上自行启动浏览器（手机内嵌引擎无法提供）。
   */
  browserMode?: 'none' | 'external' | 'embedded' | 'choice' | 'plugin'
  cookieCapture?: string | null
  /** A2A-MOBILE-AUTH-PLUGIN-FIX：手机 WebView 打开官方 HTTPS 页并受限捕获
   * 声明的 localStorage/Cookie，再交给插件换票。 */
  mobileAuth?: {
    url: string
    allowedHosts: string[]
    allowedOrigins?: string[]
    profile?: string
    capture:
      | { kind: 'localStorage'; keys: string[] }
      | { kind: 'cookies'; keys?: string[]; required?: string[]; optional?: string[] }
  }
  validatesCallback?: boolean
  prompts?: DynamicLoginField[]
  fields?: DynamicLoginField[]
  inputs?: DynamicLoginField[]
  dynamicPrompts?: boolean
  file?: {
    field: string
    accept: string
    maxBytes: number
    binary: boolean
  }
  sms?: SmsConfig
}

export type DynamicLoginStart = {
  state?: string
  flow?: string
  provider?: string
  methodIndex?: number
  managedLogin?: boolean
  url?: string
  authUrl?: string
  instructions?: string
  browserMode?: string
  manualCallback?: boolean
  callbackInput?: 'url' | 'code'
  pollIntervalMs?: number
  interactionType?: string
  allowedHosts?: string[]
  cookieCapture?: string | null
  captureCallback?: boolean
  loopbackTargets?: string[]
  /** A2A-AUTH-BROWSER-FIX：网关代理回环回调时返回的手机系统认证中转 URL。 */
  mobileCallbackUrl?: string
  mobileAuth?: DynamicLoginMethod['mobileAuth']
  script_login?: { mobileAuth?: DynamicLoginMethod['mobileAuth'] }
}

export type SmsInteractionStep = {
  id: string
  type: 'sms'
  title: string
  sms: {
    config: SmsConfig
    phone: string
    countryCode: string
    sent: boolean
    expired: boolean
    retryAfterSeconds: number
    expiresAfterSeconds: number
    message?: string
    challenge: SmsChallenge | null
  }
}

export type GenericInteractionStep = {
  id: string
  type?: 'generic'
  title: string
  message: string
  fields: Array<{
    key: string
    label: string
    type: 'text' | 'select'
    secret: boolean
    optional: boolean
    options: Array<{ value: string; label: string }>
  }>
  captcha?: PluginCaptchaConfig | null
  qr?: LoginQr | null
}

export type ManagedInteractionStep = {
  id: string
  type: 'managed'
  provider: string
  flow: string
  methodIndex: number
  status: 'preparing' | 'ready' | 'processing'
  title: string
  message: string
  fields: []
  expiresAt: number
  remainingMs: number
  captcha: null | {
    engine: 'aliyun'
    protocol: 'v2'
    configId: string
    prefix: string
    sceneId: string
    region: string
  }
  browser: null | {
    url: string
    browserMode: 'external' | 'embedded'
    manualCallback: boolean
    callbackInput: 'url'
  }
}

export type LoginInteractionStep = SmsInteractionStep | GenericInteractionStep | ManagedInteractionStep

export type DynamicLoginWait = {
  pending?: boolean
  done?: boolean
  saved?: boolean | null
  error?: string
  instructions?: string
  hint?: string
  session?: {
    accountId?: string
    nickname?: string
    provider?: string
  } | null
}

export function fetchLoginMethods(provider: string, signal?: AbortSignal): Promise<{
  methods?: DynamicLoginMethod[]
  provider?: string
  label?: string
}> {
  return apiCall(
    `/api/session/login/methods?provider=${encodeURIComponent(provider)}&locale=${encodeURIComponent(locale())}`,
    { signal },
  )
}

export function startDynamicLogin(input: {
  provider: string
  methodIndex: number
  inputs: Record<string, string>
  /** external：系统浏览器；embedded：客户端 App 内嵌窗口（手机 App 的 WebView 登录）。 */
  mode?: 'external' | 'embedded' | 'mobile'
  mobileCallbackUrl?: string
  gatewayBase?: string
}): Promise<DynamicLoginStart> {
  const { gatewayBase, ...body } = input
  return apiCall('/api/session/login/start', {
    method: 'POST',
    body: { ...body, mode: input.mode || 'external' },
    quiet: true,
    ...(gatewayBase ? { gatewayBase } : {}),
  })
}

export function waitDynamicLogin(state: string, signal?: AbortSignal, gatewayBase?: string): Promise<DynamicLoginWait> {
  return apiCall(`/api/session/login/wait?state=${encodeURIComponent(state)}`, {
    signal,
    quiet: true,
    ...(gatewayBase ? { gatewayBase } : {}),
  })
}

export function cancelDynamicLogin(state: string, gatewayBase?: string): Promise<{ canceled?: boolean }> {
  return apiCall('/api/session/login/cancel', {
    method: 'POST',
    body: { state },
    quiet: true,
    ...(gatewayBase ? { gatewayBase } : {}),
  })
}

export function fetchLoginInteraction(
  state: string,
  signal?: AbortSignal,
  gatewayBase?: string,
): Promise<{ interaction: LoginInteractionStep | null }> {
  return apiCall(`/api/session/login/interaction?state=${encodeURIComponent(state)}`, {
    signal,
    quiet: true,
    ...(gatewayBase ? { gatewayBase } : {}),
  })
}

export function submitLoginInteraction(
  body: Record<string, unknown>,
  gatewayBase?: string,
): Promise<{ accepted?: boolean; accountId?: string }> {
  return apiCall('/api/session/login/interaction', {
    method: 'POST',
    body,
    quiet: true,
    ...(gatewayBase ? { gatewayBase } : {}),
  })
}

export function submitDynamicCallback(
  state: string,
  callbackUrl: string,
  gatewayBase?: string,
): Promise<{ accountId?: string; accepted?: boolean; retryable?: boolean; nextUrl?: string; hint?: string }> {
  return apiCall('/api/session/login/callback', {
    method: 'POST',
    body: { state, callbackUrl },
    quiet: true,
    ...(gatewayBase ? { gatewayBase } : {}),
  })
}

export function createAccountDirect(input: {
  provider: string
  methodIndex: number
  name?: string
  inputs: Record<string, string>
  authFileContent?: string
  authFileB64?: string
  authFileName?: string
  bundlePassword?: string
  proxy?: unknown
  enabled?: boolean
  allowRouteSkip?: boolean
  maxConcurrent?: number
  maxRpm?: number
  rpmWaitSeconds?: number
  userAgent?: string
  usageQuery?: UsageQuerySettings
  limiterGroups?: LimiterGroup[]
  balanceQuery?: Record<string, string>
}): Promise<{
  account?: { id?: string; provider?: string }
  warning?: string
  batch?: boolean
  added?: number
  updated?: number
  skipped?: number
  failed?: number
}> {
  return apiCall('/api/accounts', { method: 'POST', body: input })
}

/* ─── 签到中心 ───────────────────────────────────────────── */

export type CheckinAccountItem = {
  id: string
  name?: string
  provider?: string
  providerLabel?: string
  enabled?: boolean
  todayDone?: boolean
  lastAt?: number | null
  lastOutcome?: string | null
  lastMessage?: string | null
  lastCredit?: number | null
  streak?: number | null
}

export type CheckinProviderGroup = {
  provider: string
  label?: string
  todayDone?: number
  todayEligible?: number
  accounts?: CheckinAccountItem[]
}

export type CheckinCenterPayload = {
  daily?: {
    todayDone?: number
    todayEligible?: number
    providers?: CheckinProviderGroup[]
    accounts?: CheckinAccountItem[]
  }
  auto?: {
    enabled?: boolean
  }
}

export type CheckinRunResult = {
  total?: number
  succeeded?: number
  alreadyDone?: number
  failed?: number
  /** 批量没签完时的原因：时间预算用完（`deadline`）或被叫停（`cancelled`）；签完了没有这个键 */
  stopped?: 'deadline' | 'cancelled'
  /** 批量没签完时，还有多少个账号没轮到 */
  remaining?: number
  results?: Array<{
    id?: string
    name?: string
    provider?: string
    outcome?: string
    message?: string
    credit?: number | null
  }>
}

/** 批量没签完时的说明，拼在完成提示后面；签完了是空串 */
export function checkinStoppedNote(result?: CheckinRunResult | null): string {
  if (!result?.stopped) return ''
  const left = result.remaining ?? 0
  return result.stopped === 'cancelled'
    ? `，已停止，还有 ${left} 个没轮到`
    : `，这一轮先停下，还有 ${left} 个没轮到，再点一次接着签`
}

export function fetchHomeCheckinSummary(signal?: AbortSignal): Promise<CheckinCenterPayload> {
  return apiCall('/api/checkin-center?view=summary', { signal })
}

export function fetchCheckinCenter(signal?: AbortSignal): Promise<CheckinCenterPayload> {
  return apiCall('/api/checkin-center', { signal })
}

export async function runCheckin(id?: string): Promise<CheckinRunResult> {
  const stop = watchClaimVerification(id)
  try {
    return await apiCall('/api/accounts/checkin', { method: 'POST', body: id ? { id } : {} })
  } finally {
    stop()
  }
}

export function setAutoCheckin(enabled: boolean): Promise<unknown> {
  return apiCall('/api/auto-checkin', { method: 'POST', body: { enabled } })
}

/* ─── 统计与总览 ─────────────────────────────────────────── */

export type StatsOverview = {
  requests?: number
  successful?: number
  tokens?: number
  costUsd?: number
  unpricedRequests?: number
  activeDays?: number
  streak?: number
  topModel?: { model?: string; tokens?: number; percentage?: number } | null
}

export type StatsDimension = {
  id?: string
  label?: string
  model?: string
  requests?: number
  success?: number
  failures?: number
  totalTokens?: number
  tokens?: number
  costUsd?: number
  unpricedRequests?: number
  percentage?: number
  successRate?: number | null
}

export type StatsSummary = {
  range?: string
  currency?: 'usd' | 'cny'
  exchangeRate?: number
  fx?: { rate: number; updatedAt: number; stale: boolean; fallback: boolean }
  overview?: StatsOverview
  models?: StatsDimension[]
  providers?: StatsDimension[]
  accounts?: StatsDimension[]
}

export type StatsRange = 'today' | 'yesterday' | '7' | '30' | 'all'

export function fetchStatsSummary(range: StatsRange, signal?: AbortSignal): Promise<StatsSummary> {
  return apiCall<StatsSummary>(`/api/stats/summary?range=${encodeURIComponent(range)}`, { signal })
}

/* ─── 模型管理与测试 ─────────────────────────────────────── */

export type ManageModel = {
  id?: string
  name?: string
  provider?: string
  providerLabel?: string
  source?: string
  kind?: string
  enabled?: boolean
  aliases?: string[]
  reasoning?: string | null
  protocol?: string
  supports_image_generation?: boolean
  supports_image_editing?: boolean
  effectiveProtocol?: string
  supports_embeddings?: boolean
  supports_rerank?: boolean
  supports_decisions?: boolean
  toolCallingMode?: string | null
  reasoningLevels?: string[] | null
  pricing?: import('./pricing').ModelPricingInfo | null
  capabilities?: Record<string, unknown> | null
  capOverrides?: string[] | null
  capSources?: Record<string, string> | null
}

export type ManageMapping = {
  alias?: string
  target?: string
  provider?: string
  enabled?: boolean
  reasoning?: string | null
  ownedBy?: string | null
  isDefault?: boolean
  dangling?: boolean
  carried?: boolean
}

export type ManageView = {
  models?: ManageModel[]
  mappings?: ManageMapping[]
  providers?: Array<{
    provider?: string
    providerLabel?: string
    count?: number
    source?: string
    refreshedAt?: number
    settingsAvailable?: boolean
  }>
  reasoningLevels?: string[]
}

export function fetchManageModels(signal?: AbortSignal): Promise<ManageView> {
  return apiCall<ManageView>('/api/models/manage', { signal })
}

export function setModelEnabled(payload: {
  id: string
  provider: string
  enabled: boolean
}): Promise<ManageView> {
  return apiCall<ManageView>('/api/models/state', { method: 'POST', body: payload })
}

export type ModelsRefreshPayload = {
  accounts?: Record<string, string>
  providers?: string[]
}

export type ModelsRefreshItem = {
  id?: string
  provider?: string
  providerLabel?: string
  accountId?: string
  status?: 'refreshed' | 'failed' | 'skipped' | string
  message?: string | null
  count?: number | null
  refreshedAt?: number | null
  fixed?: boolean
  retryAt?: number | null
  durationMs?: number | null
}

export type ModelsRefreshResponse = {
  results?: ModelsRefreshItem[]
  refreshed?: number
  skipped?: number
  failed?: number
  runId?: number
  models?: Array<{ id?: string; name?: string; provider?: string; providerLabel?: string }>
}

export function refreshModelsCatalog(payload?: ModelsRefreshPayload): Promise<ModelsRefreshResponse> {
  return apiCall<ModelsRefreshResponse>('/api/models/refresh', { method: 'POST', body: payload ?? {} })
}

export function saveModelMapping(payload: {
  alias: string
  target: string
  provider?: string
  reasoning?: string | null
  ownedBy?: string | null
  enabled?: boolean
  create?: boolean
}): Promise<ManageView> {
  return apiCall<ManageView>('/api/models/mappings', { method: 'POST', body: payload })
}

export function removeModelMapping(payload: {
  alias: string
  target: string
  provider?: string
}): Promise<ManageView> {
  return apiCall<ManageView>('/api/models/mappings/remove', { method: 'POST', body: payload })
}

export type CustomProviderModelRecord = {
  id: string
  kind?: string
  enabled?: boolean
  reasoning?: string
  protocol?: string
  capabilities?: Record<string, unknown>
  supports_image_generation?: boolean
  supports_image_editing?: boolean
  supports_embeddings?: boolean
  supports_rerank?: boolean
  supports_decisions?: boolean
  reasoningLevels?: string[] | null
  pricing?: import('./pricing').ModelPricingInfo | null
}

export type CustomProviderMappingRecord = {
  alias: string
  target: string
  enabled?: boolean
  reasoning?: string
}

export type CustomProviderRecord = CustomProviderSummary

export function createCustomProvider(payload: {
  name: string
  protocol: string
  baseUrl: string
  urlSuffix?: string
  presetKey?: string
  headers?: Record<string, string>
  extraBody?: Record<string, unknown>
  extraBodyMode?: 'default' | 'override'
  anthropicToolType?: string
  clientEmulation?: string
  balanceScheme?: string
  apiKey?: string
  noAuth?: boolean
  accountName?: string
  proxy?: unknown
  enabled?: boolean
  allowRouteSkip?: boolean
  maxConcurrent?: number
  maxRpm?: number
  rpmWaitSeconds?: number
  userAgent?: string
  usageQuery?: UsageQuerySettings
  limiterGroups?: LimiterGroup[]
  balanceQuery?: Record<string, string>
  models?: Array<{ id: string; enabled?: boolean; reasoning?: string; protocol?: string }>
}): Promise<{ provider?: CustomProviderRecord; account?: Account }> {
  return apiCall<{ provider?: CustomProviderRecord; account?: Account }>('/api/custom-providers', {
    method: 'POST',
    body: payload,
  })
}

export function addCustomProviderAccount(payload: {
  provider: string
  name?: string
  apiKey?: string
  noAuth?: boolean
  proxy?: unknown
  enabled?: boolean
  allowRouteSkip?: boolean
  maxConcurrent?: number
  maxRpm?: number
  rpmWaitSeconds?: number
  userAgent?: string
  usageQuery?: UsageQuerySettings
  limiterGroups?: LimiterGroup[]
  balanceQuery?: Record<string, string>
}): Promise<{ account?: Account }> {
  return apiCall<{ account?: Account }>('/api/accounts', {
    method: 'POST',
    body: payload,
  })
}

export function saveCustomProviderModels(payload: {
  providerId: string
  models: Array<{
    id: string
    enabled: boolean
    reasoning: string
    protocol?: string
    capabilities?: Record<string, unknown>
  }>
  mappings: Array<{
    alias: string
    target: string
    enabled: boolean
    reasoning: string
  }>
}): Promise<{ provider?: CustomProviderRecord }> {
  return apiCall<{ provider?: CustomProviderRecord }>('/api/custom-providers/models', {
    method: 'POST',
    body: payload,
  })
}

export type ModelTestImage = {
  id: string
  url?: string
  mime?: string
  width?: number
  height?: number
  revised_prompt?: string
}

export type ModelTestResponse = {
  ok?: boolean
  success?: boolean
  status?: number
  durationMs?: number
  duration_ms?: number
  firstByteMs?: number
  firstResponseMs?: number
  ttfb_ms?: number | null
  prompt_tokens?: number
  completion_tokens?: number
  total_tokens?: number
  accountId?: string
  account_id?: string
  accountName?: string
  account_name?: string
  upstream_model?: string | null
  upstream_reasoning?: string | null
  attempts?: number
  apiKeyId?: string
  apiKeyName?: string
  apiKeySource?: string
  provider?: string
  model?: string
  protocol?: string
  reply?: string
  content?: string
  reasoning?: string
  images?: ModelTestImage[]
  error?: string
  usage?: { promptTokens?: number; completionTokens?: number; totalTokens?: number }
}

export function testModelOnline(
  payload: {
    provider: string
    model: string
    account_id?: string
    prompt?: string
    system_prompt?: string
    reasoning?: string
    stream?: boolean
    size?: string
    images?: string[]
    timeout_secs?: number
    test_id?: string
    protocol?:
      | 'chat_completions'
      | 'responses'
      | 'anthropic'
      | 'gemini'
      | 'images_generations'
      | 'images_edits'
      | 'embeddings'
      | 'rerank'
      | 'decisions'
      | 'systemone'
      | 'tts'
      | 'transcription'
  },
  options?: AbortSignal | { signal?: AbortSignal; apiKey?: string },
  legacyOptions?: { apiKey?: string },
): Promise<ModelTestResponse> {
  // A2A-MOBILE-TESTMODEL-OPTIONS-FIX：兼容两套调用形态 ——
  // 旧：(payload, signal?, { apiKey }?)（OEM models-test-sheet / assistant-tools / models-fingerprint）；
  // 新：(payload, { signal?, apiKey? }?)（上游 v3.7.9 新增指纹面板 / ForwardingSheets）。
  const legacy = options instanceof AbortSignal || legacyOptions !== undefined
  const signal = legacy ? (options instanceof AbortSignal ? options : undefined) : options?.signal
  const apiKey = legacy
    ? legacyOptions?.apiKey ?? (options && !(options instanceof AbortSignal) ? options.apiKey : undefined)
    : options?.apiKey
  return apiCall<ModelTestResponse>('/api/models/test', {
    method: 'POST',
    body: payload,
    signal,
    ...(apiKey !== undefined ? { apiKey } : {}),
  })
}

/* ─── 模型指纹（G-12；参考库状态 / 刷新 / 探针生成 / 本地评分） ─── */

export function fetchFingerprintStatus(signal?: AbortSignal): Promise<FingerprintStatusResponse> {
  return apiCall<FingerprintStatusResponse>('/api/models/fingerprint/status', { signal })
}

export function refreshFingerprintBank(): Promise<FingerprintRefreshResponse> {
  return apiCall<FingerprintRefreshResponse>('/api/models/fingerprint/refresh', { method: 'POST' })
}

export function generateFingerprintChallenges(payload: {
  count: number
  used_lengths?: number[]
}): Promise<{ challenges?: FingerprintChallenge[] }> {
  return apiCall<{ challenges?: FingerprintChallenge[] }>('/api/models/fingerprint/challenges', {
    method: 'POST',
    body: payload,
  })
}

export function analyzeFingerprint(payload: {
  outputs: Array<{ text: string; expected_count: number }>
  reference_model?: string | null
}): Promise<FingerprintAnalyzeResponse> {
  return apiCall<FingerprintAnalyzeResponse>('/api/models/fingerprint/analyze', {
    method: 'POST',
    body: payload,
  })
}

/* ─── 路由与候选队列 ─────────────────────────────────────── */

export type RouteSettings = {
  routingStrategy?: string
  routingSticky?: string
  routingPriority?: string
  routingBusyPolicy?: string
  routingFailoverBackoff?: boolean
  routingSink?: boolean
  routingBreakerEnabled?: boolean
  routingBreakerThreshold?: number
  routingBreakerTimeoutSeconds?: number
  routingBreakerSuccessThreshold?: number
  providerPrefixedModels?: boolean
}

export type RouteQueueEntry = {
  id: string
  name: string
  provider: string
  providerLabel?: string
  state: string
  reason: string
  resetAt?: number | null
  priority?: number | null
}

export type RouteQueuePayload = {
  strategy?: string
  sticky?: string
  priority?: string
  busyPolicy?: string
  model?: string | null
  lastRequestModel?: string | null
  pickedId?: string
  ordered?: RouteQueueEntry[]
  blocked?: RouteQueueEntry[]
}

export function fetchRoutingConfig(signal?: AbortSignal): Promise<RouteSettings> {
  return apiCall<RouteSettings>('/api/routing', { signal })
}

export function saveRoutingConfig(patch: Partial<RouteSettings>): Promise<RouteSettings> {
  return apiCall<RouteSettings>('/api/routing', { method: 'PUT', body: patch })
}

export function fetchRoutingQueue(model?: string, signal?: AbortSignal): Promise<RouteQueuePayload> {
  const query = model?.trim() ? `?model=${encodeURIComponent(model.trim())}` : ''
  return apiCall<RouteQueuePayload>(`/api/routing/queue${query}`, { signal })
}

/* ─── 网关 API Key ───────────────────────────────────────── */

export type KeyUsageMetric = 'tokens' | 'requests'

export type KeyUsageLimit = {
  metric: KeyUsageMetric
  daily?: number | null
  weekly?: number | null
  monthly?: number | null
  total?: number | null
}

export type KeyUsageWindow = {
  tokens: number
  requests: number
  resetsAt?: number
}

export type KeyUsageSnapshot = {
  daily: KeyUsageWindow
  weekly: KeyUsageWindow
  monthly: KeyUsageWindow
  total: KeyUsageWindow
  exceeded: boolean
  exceededPeriod?: 'daily' | 'weekly' | 'monthly' | 'total' | null
  exceededReason?: string | null
}

export type GatewayKeyRole = 'user' | 'admin'

export type KeyAccountOption = {
  id: string
  name?: string
  provider: string
  providerLabel?: string
  enabled?: boolean
}

export type KeyRoutingGroupOption = {
  id: string
  name: string
  model: string
  memberCount?: number
}

export type GatewayKey = {
  id?: string
  name?: string
  key?: string
  masked?: string
  enabled?: boolean
  createdAt?: number
  /** 显式角色；老 Key 迁移为 admin，新 Key 默认 user */
  role?: GatewayKeyRole
  expiresAt?: number | null
  expired?: boolean
  allowedProviders?: string[]
  allowedAccounts?: string[]
  allowedRoutingGroups?: string[]
  allowedModels?: string[]
  providerListMode?: 'allow' | 'deny'
  accountListMode?: 'allow' | 'deny'
  routingGroupListMode?: 'allow' | 'deny'
  modelListMode?: 'allow' | 'deny'
  maxConcurrent?: number | null
  inFlight?: number
  usageLimit?: KeyUsageLimit | null
  usage?: KeyUsageSnapshot | null
}

export type KeysPayload = {
  keys?: GatewayKey[]
  authRequired?: boolean
  providers?: ProviderSummary[]
  accounts?: KeyAccountOption[]
  routingGroups?: KeyRoutingGroupOption[]
  modelsByProvider?: Record<string, string[]>
  created?: GatewayKey
}

export function fetchKeys(signal?: AbortSignal): Promise<KeysPayload> {
  return apiCall<KeysPayload>('/api/keys', { signal })
}

export function createKey(payload: {
  name: string
  key?: string
  role?: GatewayKeyRole
  allowedProviders: string[]
  allowedAccounts?: string[]
  allowedRoutingGroups?: string[]
  allowedModels: string[]
  providerListMode?: 'allow' | 'deny'
  accountListMode?: 'allow' | 'deny'
  routingGroupListMode?: 'allow' | 'deny'
  modelListMode?: 'allow' | 'deny'
  expiresAt?: number | null
  maxConcurrent?: number | null
  usageLimit?: KeyUsageLimit | null
}): Promise<KeysPayload & { created?: GatewayKey }> {
  return apiCall('/api/keys', { method: 'POST', body: payload })
}

export function updateKey(
  id: string,
  patch: {
    name?: string
    enabled?: boolean
    role?: GatewayKeyRole
    allowedProviders?: string[]
    allowedAccounts?: string[]
    allowedRoutingGroups?: string[]
    allowedModels?: string[]
    providerListMode?: 'allow' | 'deny'
    accountListMode?: 'allow' | 'deny'
    routingGroupListMode?: 'allow' | 'deny'
    modelListMode?: 'allow' | 'deny'
    expiresAt?: number | null
    maxConcurrent?: number | null
    usageLimit?: KeyUsageLimit | null
  },
): Promise<KeysPayload> {
  return apiCall<KeysPayload>(`/api/keys/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: patch,
  })
}

export function deleteKey(id: string): Promise<KeysPayload> {
  return apiCall<KeysPayload>(`/api/keys/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export function cloneKey(id: string): Promise<KeysPayload> {
  return apiCall<KeysPayload>(`/api/keys/${encodeURIComponent(id)}/clone`, {
    method: 'POST',
    body: {},
  })
}

export function resetKeyUsage(id: string): Promise<KeysPayload> {
  return apiCall<KeysPayload>(`/api/keys/${encodeURIComponent(id)}/reset-usage`, {
    method: 'POST',
    body: {},
  })
}

/* ─── 代理池（账号出站代理选择 + 手机端「网络代理」页） ───── */

export type {
  ProxyImportDraft,
  ProxyImportIssue,
  ProxyImportReport,
  ProxyPoolItem,
  ProxyPoolPayload,
  ProxySettings,
  ProxyTestDraft,
  ProxyTestRecord,
  ProxyTestResult,
  ProxyUsageAccount,
  ProxyWritePayload,
} from './proxies'

import type {
  ProxyImportDraft,
  ProxyPoolItem,
  ProxyPoolPayload,
  ProxySettings,
  ProxyTestDraft,
  ProxyTestResult,
  ProxyWritePayload,
} from './proxies'

/** 账号详情 / 批量操作里选代理时的轻量读取（保持原有 401 处理口径） */
export function fetchProxyPool(signal?: AbortSignal): Promise<ProxyPoolPayload> {
  return apiCall('/api/proxies/pool', { signal })
}

/* ─── 「网络代理」管理页：全部带 quiet，401/403 由页面显示锁定态 + 登录引导 ─── */

export function loadProxyPool(signal?: AbortSignal): Promise<ProxyPoolPayload> {
  return apiCall<ProxyPoolPayload>('/api/proxies/pool', { signal, quiet: true })
}

export function createProxyPoolItem(payload: ProxyWritePayload): Promise<ProxyPoolPayload> {
  return apiCall<ProxyPoolPayload>('/api/proxies/pool', { method: 'POST', body: payload, quiet: true })
}

export function createProxyPoolItems(items: ProxyImportDraft[]): Promise<ProxyPoolPayload> {
  return apiCall<ProxyPoolPayload>('/api/proxies/pool', { method: 'POST', body: { items }, quiet: true })
}

export function updateProxyPoolItem(payload: ProxyWritePayload & { id: string }): Promise<ProxyPoolPayload> {
  return apiCall<ProxyPoolPayload>('/api/proxies/pool/update', { method: 'POST', body: payload, quiet: true })
}

export function setProxyPoolItemEnabled(id: string, enabled: boolean): Promise<ProxyPoolPayload> {
  return apiCall<ProxyPoolPayload>('/api/proxies/pool/enable', {
    method: 'POST',
    body: { id, enabled },
    quiet: true,
  })
}

export function removeProxyPoolItem(
  id: string,
  options?: { resetUpdateProxy?: boolean },
): Promise<ProxyPoolPayload> {
  return apiCall<ProxyPoolPayload>('/api/proxies/pool/remove', {
    method: 'POST',
    body: { id, ...(options?.resetUpdateProxy ? { resetUpdateProxy: true } : {}) },
    quiet: true,
  })
}

export function testProxyPoolItem(id: string): Promise<ProxyTestResult> {
  return apiCall<ProxyTestResult>('/api/proxies/pool/test', { method: 'POST', body: { id }, quiet: true })
}

export function testProxyDraft(proxy: ProxyTestDraft): Promise<ProxyTestResult> {
  return apiCall<ProxyTestResult>('/api/proxies/test', { method: 'POST', body: { proxy }, quiet: true })
}

export function syncClashProxyPool(): Promise<ProxyPoolPayload> {
  return apiCall<ProxyPoolPayload>('/api/proxies/pool/sync-clash', { method: 'POST', body: {}, quiet: true })
}

export function fetchProxySettings(signal?: AbortSignal): Promise<ProxySettings> {
  return apiCall<ProxySettings>('/api/proxies/settings', { signal, quiet: true })
}

export function saveProxySettings(testUrl: string): Promise<ProxySettings> {
  return apiCall<ProxySettings>('/api/proxies/settings', { method: 'POST', body: { testUrl }, quiet: true })
}

export type SystemProxySnapshot = {
  proxy?: {
    source?: string
    protocol?: string
    host?: string
    port?: number
    username?: string
    password?: string
  } | null
}

export function fetchSystemProxy(signal?: AbortSignal): Promise<SystemProxySnapshot> {
  return apiCall<SystemProxySnapshot>('/api/proxies/system', { signal, quiet: true })
}

export type ProxiesOverviewPayload = {
  accounts?: Array<{
    id?: string
    name?: string
    priority?: number
    enabled?: boolean
    proxy?: unknown
  }>
  clash?: unknown
  note?: string
}

export function fetchProxiesOverview(signal?: AbortSignal): Promise<ProxiesOverviewPayload> {
  return apiCall<ProxiesOverviewPayload>('/api/proxies', { signal, quiet: true })
}

export type ProxyPoolResponse = {
  items?: ProxyPoolItem[]
  clash?: {
    available?: boolean
    error?: string | null
    dir?: string
    options?: Array<{
      uid?: string
      name?: string
      port?: number
      enabled?: boolean
      profileActive?: boolean
    }>
  } | null
}

export function fetchProxyPoolWithClash(signal?: AbortSignal): Promise<ProxyPoolResponse> {
  return apiCall<ProxyPoolResponse>('/api/proxies/pool', { signal })
}

export function testProxy(payload: { proxy?: unknown; id?: string }): Promise<ProxyTestResult> {
  return apiCall<ProxyTestResult>('/api/proxies/test', { method: 'POST', body: payload })
}

/* ─── 账号自定义分组与排序（N-01） ───────────────────────── */

export function fetchProviderGroups(signal?: AbortSignal): Promise<ProviderGroupsSettings> {
  return apiCall<ProviderGroupsSettings>('/api/accounts/provider-groups', { signal })
}

export function saveProviderGroups(settings: ProviderGroupsSettings): Promise<ProviderGroupsSettings> {
  return apiCall<ProviderGroupsSettings>('/api/accounts/provider-groups', {
    method: 'PUT',
    body: settings,
  })
}

export function fetchAccountSorting(signal?: AbortSignal): Promise<AccountSorting> {
  return apiCall<AccountSorting>('/api/accounts/sorting', { signal })
}

export function saveAccountSorting(payload: {
  provider: string
  rules: AccountSortRule[] | null
  onlyIfUnset?: boolean
}): Promise<AccountSorting> {
  return apiCall<AccountSorting>('/api/accounts/sorting', { method: 'PUT', body: payload })
}

/* ─── 从其他工具导入（cc-switch，N-08） ───────────────────── */

export type CcSwitchImportProvider = {
  id: string | number
  appType?: string
  name?: string
  protocol?: string
  baseUrl?: string
  apiKey?: string
  models?: unknown[]
  modelMappings?: Array<{ alias?: string; target?: string }>
  importable?: boolean
  reason?: string
  notes?: string
}

export type CcSwitchImportScan = {
  available?: boolean
  reason?: string
  path?: string
  total?: number
  providers?: CcSwitchImportProvider[]
}

export function fetchCcSwitchImport(signal?: AbortSignal): Promise<CcSwitchImportScan> {
  return apiCall<CcSwitchImportScan>('/api/import/cc-switch', { signal })
}

/** 客户端识别内置清单（仅取 User-Agent 预置，供账号设置 UA 选择器使用）。 */
export function fetchUserAgentPresets(signal?: AbortSignal): Promise<Array<{ id: string; name: string; ua: string }>> {
  return apiCall<{ builtins?: Array<{ id?: unknown; name?: unknown; ua?: unknown }> }>('/api/client-identification', {
    signal,
  }).then(view => {
    const list: Array<{ id: string; name: string; ua: string }> = []
    for (const item of view?.builtins || []) {
      const id = typeof item.id === 'string' ? item.id : ''
      const name = typeof item.name === 'string' ? item.name : ''
      const ua = typeof item.ua === 'string' ? item.ua.trim() : ''
      if (id && name && ua) list.push({ id, name, ua })
    }
    return list
  })
}

export type GatewayConfig = {
  apiKey?: string | null
  apiKeySet?: boolean
  locale?: string | null
  defaultModel?: string | null
  newAccountsDisabledByDefault?: boolean
}

export function fetchGatewayConfig(signal?: AbortSignal): Promise<GatewayConfig> {
  return apiCall<GatewayConfig>('/api/config', { signal })
}

export function saveGatewayConfig(
  patch: { newAccountsDisabledByDefault?: boolean },
): Promise<GatewayConfig> {
  return apiCall<GatewayConfig>('/api/config', {
    method: 'POST',
    body: patch,
  })
}

export type CustomProviderSummary = {
  id?: string
  name?: string
  label?: string
  protocol?: string
  baseUrl?: string
  urlSuffix?: string
  presetKey?: string
  enabled?: boolean
  clientEmulation?: string
  userAgentOverridable?: boolean
  balanceScheme?: string
  headers?: Record<string, string>
  extraBody?: Record<string, unknown>
  extraBodyMode?: 'default' | 'override' | string
  models?: CustomProviderModelRecord[]
  mappings?: CustomProviderMappingRecord[]
}

export function fetchCustomProviders(signal?: AbortSignal): Promise<{ providers?: CustomProviderSummary[] }> {
  return apiCall<{ providers?: CustomProviderSummary[] }>('/api/custom-providers', { signal })
}

export function updateCustomProvider(patch: {
  id: string
  name?: string
  protocol?: string
  baseUrl?: string
  urlSuffix?: string
  enabled?: boolean
  clientEmulation?: string
  headers?: Record<string, string>
  extraBody?: Record<string, unknown>
  extraBodyMode?: 'default' | 'override'
}): Promise<{ provider?: CustomProviderSummary }> {
  return apiCall<{ provider?: CustomProviderSummary }>('/api/custom-providers/update', {
    method: 'POST',
    body: patch,
  })
}

export type AccountStatusFilter = 'all' | 'enabled' | 'disabled' | 'limited' | 'relogin' | 'expired'
export type AccountExpiryFilter = 'all' | 'soon' | 'expired' | 'longlived'
export type AccountUsageFilter = 'all' | 'has' | 'verification' | 'unqueried' | 'failed'

export type AccountQueryFilters = {
  q?: string
  status?: AccountStatusFilter
  providers?: string[]
  collapsed?: string[]
  expiry?: AccountExpiryFilter
  usage?: AccountUsageFilter
  offset?: number
  pageSize?: number
}

export type AccountQueryCounts = {
  status: Record<AccountStatusFilter, number>
  expiry: Record<AccountExpiryFilter, number>
  usage: Record<AccountUsageFilter, number>
}

export type AccountQueryGroup = {
  id?: string
  provider?: string
  label?: string
  count?: number
  total?: number
  enabled?: number
  disabled?: number
  limited?: number
  matched?: number
  balance?: GroupBalanceData | null
  dailyBurn?: GroupDailyBurnSummary | null
}

export type AccountQueryResponse = {
  mobile?: boolean
  counts?: AccountQueryCounts
  groups?: AccountQueryGroup[]
  accounts: Account[]
  matchedIds?: string[]
  providers?: Array<{ id?: string; label?: string }>
  currentAccountId?: string | null
  currentAccountIds?: Record<string, string | null>
  total?: number
  displayTotal?: number
  offset?: number
  pageSize?: number
  summary?: AccountListSummary
}

export function queryAccounts(
  filters: AccountQueryFilters,
  signal?: AbortSignal,
): Promise<AccountQueryResponse> {
  const { pageSize = 50, offset = 0, ...rest } = filters
  return apiCall<AccountQueryResponse>('/api/accounts/query', {
    method: 'POST',
    body: {
      mobile: true,
      pageSize,
      offset,
      utcOffsetMinutes: -new Date().getTimezoneOffset(),
      ...rest,
    },
    signal,
  })
}

export * from './api-extras'
export * from './api-checkin'
export * from './api-zcode'
export * from './api-routing'
export * from './api-features'
