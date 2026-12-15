// 手机端「账号批量操作」的纯逻辑（无 React / 浏览器依赖，可被 node --test 直接跑）。
//
// 口径来源：
//   · 桌面 `accounts-batch-dialog.tsx`：动作列表、参数校验、payload 组装、结果汇总。
//   · 桌面 `accounts-shared.ts`：`BatchAccountsPayload` / `BatchAccountsResult` 形状。
//   · 服务端 `server/api/accounts_batch.rs`：POST /api/accounts/batch 的动作与字段白名单。
//   · 桌面 `accounts-batch-refresh.ts`：逐账号刷新 Token（batch 端点不处理 refresh）。
//   · 桌面 `accounts-warmup.tsx`：预热走 maintenance/warmup/manual，不走 batch 端点。

import { t } from './i18n'
import {
  DEFAULT_USAGE_RETRIES,
  DEFAULT_USAGE_SCHEDULE_MODE,
  USAGE_QUERY_DEFAULT_TIMEOUT,
  USAGE_QUERY_MAX_RETRIES,
  USAGE_QUERY_MAX_SECONDS,
  USAGE_QUERY_MAX_TIMEOUT,
  USAGE_QUERY_MIN_SECONDS,
  normalizeUsageScheduleMode,
  type UsageQuerySettings,
  type UsageScheduleMode,
} from '../../../ui-shared/usage-query-settings'
import type { MaintenanceDetail, WarmupConfigPayload, WarmupProviderOption, WarmupWindowTarget } from '../../../ui-shared/maintenance-types'
import type {
  Account,
  BatchAccountsPayload,
  BatchAccountsResult,
  ManualWarmupPayload,
  RefreshAccountResult,
} from './api'
import {
  batchNeedsBalance,
  buildBatchLimiterFields,
  type LimiterBatchMode,
  type LimiterGroup,
} from './account-limiter'

/** 与桌面 `ACCOUNT_CONCURRENCY_MAX` / 后端 `MAX_CONCURRENT_LIMIT` 一致。 */
export const BATCH_CONCURRENCY_MAX = 999
export const BATCH_RPM_MAX = 100_000
export const BATCH_RPM_WAIT_DEFAULT = 60
export const BATCH_RPM_WAIT_MAX = 300

export type BatchActionId =
  | 'proxy'
  | 'concurrency'
  | 'rateLimit'
  | 'usageQuery'
  | 'limiters'
  | 'refresh'
  | 'enable'
  | 'disable'
  | 'warmup'
  | 'remove'

export type BatchActionDef = {
  id: BatchActionId
  /** 中文即键，渲染时交给 t()。 */
  label: string
  danger?: boolean
  /** 手机端暂缺的依赖（如 G-15 限制器数据模型）；按钮置灰并标注「暂缺」。 */
  unavailable?: boolean
  unavailableReason?: string
}

/** 与桌面 `BATCH_ACTIONS` 同序：proxy / concurrency / rateLimit / usageQuery / limiters / refresh / enable / disable / warmup / remove。 */
export const BATCH_ACTIONS: readonly BatchActionDef[] = [
  { id: 'proxy', label: '修改代理' },
  { id: 'concurrency', label: '并发上限' },
  { id: 'rateLimit', label: '请求速率' },
  { id: 'usageQuery', label: '查询设置' },
  {
    id: 'limiters',
    label: '限制器',
  },
  { id: 'refresh', label: '刷新 Token' },
  { id: 'enable', label: '启用' },
  { id: 'disable', label: '禁用' },
  { id: 'warmup', label: '预热' },
  { id: 'remove', label: '删除', danger: true },
]

/** 走 `POST /api/accounts/batch` 的动作（refresh / warmup 走各自接口）。 */
export const BATCH_ENDPOINT_ACTIONS: ReadonlySet<BatchActionId> = new Set<BatchActionId>([
  'proxy',
  'concurrency',
  'rateLimit',
  'usageQuery',
  'limiters',
  'enable',
  'disable',
  'remove',
])

export function batchActionOf(action: BatchActionId): BatchActionDef {
  return BATCH_ACTIONS.find(item => item.id === action) || BATCH_ACTIONS[0]
}

export function batchActionLabel(action: BatchActionId): string {
  switch (action) {
    case 'proxy':
      return t('修改代理')
    case 'concurrency':
      return t('并发上限')
    case 'rateLimit':
      return t('请求速率')
    case 'usageQuery':
      return t('查询设置')
    case 'limiters':
      return t('限制器')
    case 'refresh':
      return t('刷新 Token')
    case 'enable':
      return t('启用')
    case 'disable':
      return t('禁用')
    case 'warmup':
      return t('预热')
    case 'remove':
      return t('删除')
    default:
      return t(batchActionOf(action).label)
  }
}

export function batchAccountLabel(account: Account | null | undefined): string {
  if (!account) return ''
  return (
    account.name?.trim()
    || account.displayName?.trim()
    || account.nickname?.trim()
    || account.email?.trim()
    || account.id
  )
}

/** 去重并保留原顺序（服务端也会去重，这里先归一保证回执校验的 id 集合一致）。 */
export function normalizeBatchIds(ids: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of ids) {
    const id = String(raw || '')
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push(id)
  }
  return out
}

/* ─── 余额查询能力判定（与桌面 supportsUsage 同序：插件申报 → 内置表 → 通用兜底） ─── */

const USAGE_UNSUPPORTED_BUILTIN = new Set(['commandcode', 'monkeycode', 'monkeycode-intl'])
const USAGE_SUPPORTED_BUILTIN = new Set([
  'workbuddy',
  'workbuddy-intl',
  'raccoon',
  'catpaw',
  'autoclaw',
  'autoclaw-intl',
  'qoder',
  'qoder-intl',
  'qwenwork',
  'qwenwork-intl',
  'cline-free',
  'accio',
  'accio-cn',
  'zcode',
  'zcode-intl',
  'codearts',
  'trae',
  'loomy',
  'kuku',
  'officeace',
  'antigravity',
  'chatglm',
  'modelscope',
  'modelscope-intl',
  'atomcode',
  'lobsterai',
  'orcaterm',
])

export type DeclaredAccountFeatures = Record<string, { usage?: boolean } | undefined> | null | undefined

export function supportsUsageAccount(account: Account, declared?: DeclaredAccountFeatures): boolean {
  if (account.isGuest === true) return false
  const provider = String(account.provider || '').trim()
  if (provider.startsWith('custom-')) {
    const scheme = (account as { balanceQuery?: { scheme?: unknown } }).balanceQuery?.scheme
    return Boolean(scheme)
  }
  const declaredEntry = declared ? declared[provider] : undefined
  if (declaredEntry && typeof declaredEntry === 'object') return declaredEntry.usage === true
  if (USAGE_UNSUPPORTED_BUILTIN.has(provider)) return false
  return USAGE_SUPPORTED_BUILTIN.has(provider)
}

/* ─── 作用对象 / 跳过名单 ──────────────────────────────────── */

export type BatchSkipItem = {
  account: Account
  reason: string
}

export type BatchTargets = {
  targets: Account[]
  skipped: BatchSkipItem[]
}

/**
 * 与桌面 BatchOperationsPanel 同一口径：
 *   usageQuery 只作用于支持余额查询的账号（其余跳过）；
 *   warmup 只作用于启用中的账号（已禁用跳过）；
 *   其余动作作用于全部选中账号。
 */
export function resolveBatchTargets(
  action: BatchActionId,
  accounts: readonly Account[],
  declared?: DeclaredAccountFeatures,
  limiter?: { mode: LimiterBatchMode; groups: readonly LimiterGroup[] },
): BatchTargets {
  const limiterNeedsBalance = action === 'limiters'
    && Boolean(limiter)
    && (limiter!.mode === 'append' || limiter!.mode === 'replace')
    && batchNeedsBalance(limiter!.groups)
  if (action === 'usageQuery' || limiterNeedsBalance) {
    const targets: Account[] = []
    const skipped: BatchSkipItem[] = []
    for (const account of accounts) {
      if (supportsUsageAccount(account, declared)) targets.push(account)
      else skipped.push({ account, reason: t('该提供商不支持余额查询') })
    }
    return { targets, skipped }
  }
  if (action === 'warmup') {
    const targets: Account[] = []
    const skipped: BatchSkipItem[] = []
    for (const account of accounts) {
      if (account.enabled !== false) targets.push(account)
      else skipped.push({ account, reason: t('已禁用跳过') })
    }
    return { targets, skipped }
  }
  return { targets: [...accounts], skipped: [] }
}

/** 批量禁用 / 删除后是否将没有任何启用中的账号（桌面 confirmOperation 的同款兜底提醒）。 */
export function willDisableAllEnabled(
  accounts: readonly Account[],
  selectedIds: readonly string[],
  action: BatchActionId,
): boolean {
  if (action !== 'disable' && action !== 'remove') return false
  const picked = new Set(selectedIds)
  const enabled = accounts.filter(account => account.enabled !== false)
  if (enabled.length === 0) return false
  return enabled.every(account => picked.has(account.id))
}

/* ─── 代理草稿 → payload（对齐桌面 accounts-proxy-form.tsx readProxyDraft） ─── */

export type BatchProxyMode = 'system' | 'direct' | 'pool' | 'custom'

export type BatchProxyDraft = {
  mode: BatchProxyMode
  proxyId: string
  protocol: 'http' | 'socks5'
  host: string
  port: string
  username: string
  password: string
}

export function initialProxyDraft(): BatchProxyDraft {
  return {
    mode: 'system',
    proxyId: '',
    protocol: 'http',
    host: '',
    port: '',
    username: '',
    password: '',
  }
}

export function buildProxyPayload(draft: BatchProxyDraft): { value: unknown } | { error: string } {
  if (draft.mode === 'system') return { value: null }
  if (draft.mode === 'direct') return { value: { source: 'direct' } }
  if (draft.mode === 'pool') {
    if (!draft.proxyId) return { error: t('请先选择已保存的代理') }
    return { value: { source: 'pool', proxyId: draft.proxyId } }
  }
  if (draft.mode !== 'custom') return { error: t('请选择代理方式') }
  const host = draft.host.trim()
  const port = Number(draft.port)
  if (!host) return { error: t('请填写代理主机地址') }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { error: t('代理端口必须是 1-65535 的整数') }
  }
  return {
    value: {
      source: 'custom',
      protocol: draft.protocol === 'socks5' ? 'socks5' : 'http',
      host,
      port,
      username: draft.username.trim(),
      password: draft.password,
      nonDirect: false,
    },
  }
}

/* ─── 并发 / 速率 / 查询设置草稿校验（逐字对齐桌面 accounts-batch-dialog.tsx） ─── */

export function parseConcurrencyDraft(input: string): { value: number } | { error: string } {
  const raw = Number(input.trim())
  if (!input.trim() || !Number.isFinite(raw) || raw < 0) {
    return { error: t('并发上限必须是 0~{max} 的整数', { max: BATCH_CONCURRENCY_MAX }) }
  }
  return { value: Math.min(BATCH_CONCURRENCY_MAX, Math.round(raw)) }
}

export function parseRateLimitDraft(
  rpmInput: string,
  waitInput: string,
): { value: { maxRpm: number; rpmWaitSeconds?: number } } | { error: string } {
  const raw = Number(rpmInput.trim())
  if (
    !rpmInput.trim()
    || !Number.isFinite(raw)
    || !Number.isInteger(raw)
    || raw < 0
    || raw > BATCH_RPM_MAX
  ) {
    return { error: t('请求速率上限必须是 0~{max} 的整数', { max: BATCH_RPM_MAX }) }
  }
  if (raw === 0) return { value: { maxRpm: 0 } }
  const waitRaw = Number(waitInput.trim() || '0')
  if (!Number.isFinite(waitRaw) || !Number.isInteger(waitRaw) || waitRaw < 0 || waitRaw > BATCH_RPM_WAIT_MAX) {
    return { error: t('超速最长等待必须是 0~{max} 的整数秒', { max: BATCH_RPM_WAIT_MAX }) }
  }
  return { value: { maxRpm: raw, rpmWaitSeconds: waitRaw } }
}

export type BatchUsageUnit = 'seconds' | 'minutes' | 'hours'

export type BatchUsageDraft = {
  enabled: boolean
  intervalInput: string
  unit: BatchUsageUnit
  retriesInput: string
  timeoutInput: string
  scheduleMode: UsageScheduleMode
}

export const BATCH_USAGE_UNIT_SECONDS: Record<BatchUsageUnit, number> = {
  seconds: 1,
  minutes: 60,
  hours: 3600,
}

/**
 * 与桌面 accounts-batch-dialog.tsx 的批量默认草稿一致：开启、间隔留空（混选时没有共同间隔，
 * 不预填以免直接执行就覆盖整组配置）、重试 3、时限 60 秒、全局策略。
 */
export function initialUsageDraft(): BatchUsageDraft {
  return {
    enabled: true,
    intervalInput: '',
    unit: 'minutes',
    retriesInput: String(DEFAULT_USAGE_RETRIES),
    timeoutInput: String(USAGE_QUERY_DEFAULT_TIMEOUT),
    scheduleMode: DEFAULT_USAGE_SCHEDULE_MODE,
  }
}

export function formatUsageInterval(seconds: number): string {
  if (seconds > 0 && seconds % 3600 === 0) return `${seconds / 3600} ${t('小时')}`
  if (seconds > 0 && seconds % 60 === 0) return `${seconds / 60} ${t('分钟')}`
  return `${seconds} ${t('秒')}`
}

/** 草稿 → 完整 UsageQuerySettings（对齐桌面 readUsageDraft）。 */
export function buildUsageQueryPayload(draft: BatchUsageDraft): { value: UsageQuerySettings } | { error: string } {
  const retries = Number(draft.retriesInput)
  if (
    !draft.retriesInput.trim()
    || !Number.isInteger(retries)
    || retries < 0
    || retries > USAGE_QUERY_MAX_RETRIES
  ) {
    return { error: t('失败重试次数必须是 0~{max} 的整数', { max: USAGE_QUERY_MAX_RETRIES }) }
  }
  const timeoutSeconds = Number(draft.timeoutInput.trim() || String(USAGE_QUERY_DEFAULT_TIMEOUT))
  if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 15 || timeoutSeconds > USAGE_QUERY_MAX_TIMEOUT) {
    return { error: t('整轮查询时限必须是 15~180 秒的整数') }
  }
  const scheduleMode = normalizeUsageScheduleMode(draft.scheduleMode)
  if (!draft.enabled) {
    return { value: { enabled: false, interval: 0, retries, timeoutSeconds, scheduleMode } }
  }
  const input = Number(draft.intervalInput)
  if (!Number.isFinite(input) || input <= 0) return { error: t('请填写查询间隔') }
  const seconds = Math.round(input * BATCH_USAGE_UNIT_SECONDS[draft.unit])
  if (seconds < USAGE_QUERY_MIN_SECONDS || seconds > USAGE_QUERY_MAX_SECONDS) {
    return { error: t('查询间隔必须是 {min} 秒 ~ 24 小时', { min: USAGE_QUERY_MIN_SECONDS }) }
  }
  return { value: { enabled: true, interval: seconds, retries, timeoutSeconds, scheduleMode } }
}

/* ─── 批量请求体组装（只带当前动作的字段） ─────────────────── */

export type BatchFormState = {
  action: BatchActionId
  proxy: BatchProxyDraft
  concInput: string
  rpmInput: string
  rpmWaitInput: string
  usage: BatchUsageDraft
  limiterMode: LimiterBatchMode
  limiterGroups: LimiterGroup[]
}

export function initialBatchFormState(): BatchFormState {
  return {
    action: 'proxy',
    proxy: initialProxyDraft(),
    concInput: '',
    rpmInput: '',
    rpmWaitInput: String(BATCH_RPM_WAIT_DEFAULT),
    usage: initialUsageDraft(),
    limiterMode: 'append',
    limiterGroups: [],
  }
}

/**
 * 组装 `POST /api/accounts/batch` 请求体。
 * 字段只包含当前动作所需项（未填 / 不适用的字段不出现），形状与桌面 `BatchAccountsPayload` 一致。
 */
export function buildBatchPayload(
  ids: readonly string[],
  form: BatchFormState,
): { payload: BatchAccountsPayload } | { error: string } {
  const uniqueIds = normalizeBatchIds(ids)
  if (uniqueIds.length === 0) return { error: t('没有选中的账号') }
  if (!BATCH_ENDPOINT_ACTIONS.has(form.action)) {
    return { error: t('该动作不走批量接口') }
  }
  const payload: BatchAccountsPayload = { action: form.action, ids: uniqueIds }
  switch (form.action) {
    case 'proxy': {
      const built = buildProxyPayload(form.proxy)
      if ('error' in built) return built
      payload.proxy = built.value
      break
    }
    case 'concurrency': {
      const parsed = parseConcurrencyDraft(form.concInput)
      if ('error' in parsed) return parsed
      payload.maxConcurrent = parsed.value
      break
    }
    case 'rateLimit': {
      const parsed = parseRateLimitDraft(form.rpmInput, form.rpmWaitInput)
      if ('error' in parsed) return parsed
      payload.maxRpm = parsed.value.maxRpm
      if (parsed.value.rpmWaitSeconds !== undefined) payload.rpmWaitSeconds = parsed.value.rpmWaitSeconds
      break
    }
    case 'usageQuery': {
      const parsed = buildUsageQueryPayload(form.usage)
      if ('error' in parsed) return parsed
      payload.usageQuery = parsed.value
      break
    }
    case 'limiters': {
      const built = buildBatchLimiterFields(form.limiterMode, form.limiterGroups || [])
      if ('error' in built) return built
      payload.limiterMode = built.fields.limiterMode
      if (built.fields.limiterGroups) payload.limiterGroups = built.fields.limiterGroups
      break
    }
    case 'enable':
    case 'disable':
    case 'remove':
      break
    default:
      return { error: t('该动作不走批量接口') }
  }
  return { payload }
}

/* ─── 回执校验与汇总（对齐桌面 confirmBatchResult / 摘要口径） ─── */

export function validateBatchResult(
  data: BatchAccountsResult | null | undefined,
  payload: { action: string; ids: readonly string[] },
): BatchAccountsResult {
  const accepted = data ? (payload.action === 'remove' ? data.removed : data.ok) : undefined
  if (!data || !Array.isArray(accepted)) {
    throw new Error(t('批量操作未返回结果，请刷新后确认状态'))
  }
  const ids = new Set(payload.ids)
  const seen = new Set<string>()
  const results = [...(accepted || []), ...(data.failed || []), ...(data.skipped || [])]
  if (
    results.some(item => {
      if (!item.id || !ids.has(item.id) || seen.has(item.id)) return true
      seen.add(item.id)
      return false
    })
    || seen.size !== ids.size
  ) {
    throw new Error(t('批量操作结果不完整，请刷新后核对所选账号'))
  }
  if (!Array.isArray(data.list?.accounts)) {
    throw new Error(t('批量操作结果不完整，请刷新后核对所选账号'))
  }
  return data
}

export type BatchResultItem = { id?: string; name?: string; reason?: string; error?: string }

export type BatchSummary = {
  /** 真正发生变更的数量（remove 为删除数；refresh 为刷新成功数）。 */
  ok: number
  /** 已受理但没有任何字段变化（changes 为空）的数量。 */
  unchanged: number
  skipped: BatchResultItem[]
  failed: BatchResultItem[]
}

export function summarizeBatchResult(action: string, data: BatchAccountsResult): BatchSummary {
  const failed = data.failed || []
  const skipped = data.skipped || []
  if (action === 'remove') {
    const removed = data.removed || []
    return { ok: removed.length, unchanged: 0, skipped, failed }
  }
  const accepted = data.ok || []
  if (action === 'refresh') {
    return { ok: accepted.length, unchanged: 0, skipped, failed }
  }
  const changed = accepted.filter(item => Array.isArray(item.changes) && item.changes.length > 0).length
  return { ok: changed, unchanged: accepted.length - changed, skipped, failed }
}

/* ─── 批量刷新 Token（逐账号串行，桌面 accounts-batch-refresh.ts 同款） ─── */

export type BatchRefreshProgress = { completed: number; total: number; name: string }

function providerKeyOf(account: Account | null | undefined): string {
  const id = account?.provider
  return typeof id === 'string' && id ? id : 'workbuddy'
}

export async function refreshAccountTokensBatch(
  ids: readonly string[],
  accounts: readonly Account[],
  refresh: (id: string) => Promise<RefreshAccountResult>,
  onProgress?: (progress: BatchRefreshProgress) => void,
): Promise<BatchAccountsResult> {
  const selected = normalizeBatchIds(ids)
  const byId = new Map(accounts.map(account => [account.id, account]))
  const ok: NonNullable<BatchAccountsResult['ok']> = []
  const failed: NonNullable<BatchAccountsResult['failed']> = []
  for (const [index, id] of selected.entries()) {
    const account = byId.get(id)
    const name = batchAccountLabel(account) || id
    onProgress?.({ completed: index, total: selected.length, name })
    try {
      if (!account) throw new Error(t('账号不存在，请刷新后重试'))
      const data = await refresh(id)
      const refreshed = data?.list?.accounts?.find(item => item.id === id)
      if (
        data?.refreshedId !== id
        || !refreshed
        || refreshed.needsRelogin === true
        || providerKeyOf(refreshed) !== providerKeyOf(account)
      ) {
        throw new Error(t('Token 刷新结果未确认，请刷新后核对账号状态'))
      }
      ok.push({ id, name })
    } catch (error) {
      failed.push({ id, error: error instanceof Error ? error.message : String(error) })
    }
    onProgress?.({ completed: index + 1, total: selected.length, name })
  }
  return { ok, failed, skipped: [] }
}

/* ─── 批量预热（maintenance/warmup，桌面 accounts-warmup.tsx 同款） ─── */

export type BatchWarmupDraft = {
  /** providerId -> (groupId -> model) */
  targets: Record<string, Record<string, string>>
  onlyFullWindow: boolean
  windowTarget: WarmupWindowTarget
  prompt: string
}

export const DEFAULT_WARMUP_PROMPT = '你好'

export function initialWarmupDraft(): BatchWarmupDraft {
  return {
    targets: {},
    onlyFullWindow: true,
    windowTarget: 'weekly',
    prompt: DEFAULT_WARMUP_PROMPT,
  }
}

/** 过滤出所选启用账号所属的提供商，并按桌面 useWarmupOptionsForAccounts 生成初始 targets。 */
export function resolveWarmupOptions(
  payload: WarmupConfigPayload | null | undefined,
  accountIds: readonly string[],
): { providers: WarmupProviderOption[]; draft: BatchWarmupDraft } {
  const idSet = new Set(accountIds)
  const matched = (payload?.providers || [])
    .map(provider => ({
      ...provider,
      accounts: (provider.accounts || []).filter(account => idSet.has(account.id) && account.enabled),
    }))
    .filter(provider => provider.accounts.length > 0)
  const targets: Record<string, Record<string, string>> = {}
  for (const provider of matched) {
    const savedRule = payload?.config?.providers?.[provider.id]
    const map: Record<string, string> = {}
    for (const group of provider.groups || []) {
      const preferred = savedRule?.targets?.[group.id] || group.defaultModel || group.models?.[0] || ''
      if (preferred) map[group.id] = preferred
    }
    if (Object.keys(map).length > 0) targets[provider.id] = map
  }
  return {
    providers: matched,
    draft: {
      targets,
      onlyFullWindow: payload?.config?.onlyFullWindow ?? true,
      windowTarget: payload?.config?.windowTarget || 'weekly',
      prompt: payload?.config?.prompt || DEFAULT_WARMUP_PROMPT,
    },
  }
}

export function hasSelectedWarmupTargets(draft: Pick<BatchWarmupDraft, 'targets'>): boolean {
  return Object.values(draft.targets || {}).some(map =>
    Object.values(map || {}).some(model => Boolean(String(model).trim())),
  )
}

/** 预热请求体，与桌面 startManualWarmupRun 构造的 payload 一致。 */
export function buildWarmupPayload(
  accountIds: readonly string[],
  draft: BatchWarmupDraft,
): ManualWarmupPayload {
  return {
    accountIds: normalizeBatchIds(accountIds),
    targets: draft.targets,
    onlyFullWindow: draft.onlyFullWindow,
    windowTarget: draft.windowTarget,
    prompt: draft.prompt.trim() || DEFAULT_WARMUP_PROMPT,
  }
}

/** 预热任务是否仍在跑（供 UI 决定是否继续轮询）。 */
export function isWarmupRunning(detail: MaintenanceDetail | null | undefined): boolean {
  return (detail?.status || '') === 'running'
}
