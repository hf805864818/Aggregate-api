/**
 * N-03 账号凭证查看 / 凭证与套餐编辑的纯逻辑（无 React、无网络）。
 *
 * 放在 core 层是为了能在 `node --test` 下直接跑单测（与 `add-account-providers.ts`
 * 同一分工）：UI 只负责把账号的公开形态喂进来、把返回值绑到按钮上。
 *
 * 口径与桌面端 `ui-islands` 保持一致，但**不 import ui-islands / ui-shared**：
 * 手机端是独立 Vite 工程，跨工程 import 会把桌面依赖卷进来。
 * 来源：
 *   · `accounts-settings-dialog.tsx`（isCustomAccount / isCatpaw / supportsPlanChannel /
 *     canRevealCredentials / readCredentialPatch / clearApiKey / clearBalanceToken /
 *     clearBalanceQueryField）
 *   · `balance-query.tsx`（方案字段表、has* 标记、读改动语义）
 *   · `accounts.rs`（reveal-credentials 的 probe / password / confirm 三分支）
 */

export type BalanceScheme =
  | 'sub2api'
  | 'new_api'
  | 'deepseek'
  | 'opencode'
  | 'sensenova'
  | 'zhipu'
  | 'zhipu_coding'
  | 'zhipu_zai'
  | 'zhipu_zai_coding'

export type BalanceFieldKey = 'userId' | 'accessToken' | 'username' | 'password' | 'token'

/** 账号公开形态里的 `balanceQuery`（只有登记了余额方案的自定义家才有这个键）。 */
export type BalanceQueryPublic = {
  scheme?: string
  userId?: string
  username?: string
  hasAccessToken?: boolean
  hasPassword?: boolean
  hasToken?: boolean
}

export type BalanceFieldSpec = {
  key: BalanceFieldKey
  secret: boolean
}

export type BalanceSchemeSpec = {
  id: BalanceScheme
  fields: BalanceFieldSpec[]
}

/** 与后端 `custom_accounts::BALANCE_QUERY_FIELDS` 及各方案的必填/密文字段对齐。 */
export const BALANCE_SCHEME_SPECS: Record<BalanceScheme, BalanceSchemeSpec> = {
  sub2api: { id: 'sub2api', fields: [] },
  new_api: {
    id: 'new_api',
    fields: [
      { key: 'accessToken', secret: true },
      { key: 'userId', secret: false },
    ],
  },
  deepseek: { id: 'deepseek', fields: [] },
  opencode: { id: 'opencode', fields: [] },
  sensenova: {
    id: 'sensenova',
    fields: [
      { key: 'username', secret: false },
      { key: 'password', secret: true },
    ],
  },
  zhipu: {
    id: 'zhipu',
    fields: [{ key: 'token', secret: true }],
  },
  zhipu_coding: { id: 'zhipu_coding', fields: [] },
  zhipu_zai: { id: 'zhipu_zai', fields: [] },
  zhipu_zai_coding: { id: 'zhipu_zai_coding', fields: [] },
}

export function balanceSpecOf(scheme: string | undefined | null): BalanceSchemeSpec | null {
  if (!scheme) return null
  return (BALANCE_SCHEME_SPECS as Record<string, BalanceSchemeSpec | undefined>)[scheme] ?? null
}

export function balanceFieldConfigured(
  query: BalanceQueryPublic | null | undefined,
  field: BalanceFieldSpec,
): boolean {
  if (!field.secret) return false
  if (field.key === 'accessToken') return query?.hasAccessToken === true
  if (field.key === 'password') return query?.hasPassword === true
  if (field.key === 'token') return query?.hasToken === true
  return false
}

/**
 * 该方案的查询凭证是否齐了（与后端各方案早退逐条对齐）。
 * · sub2api / deepseek / opencode / zhipu_zai / zhipu_zai_coding → 靠账号 API Key，本段恒 true；
 * · new_api → 访问令牌；sensenova → 账号 + 密码；zhipu → 令牌。
 */
export function balanceQueryConfigured(query: BalanceQueryPublic | null | undefined): boolean {
  const scheme = String(query?.scheme || '')
  if (scheme === 'new_api') return query?.hasAccessToken === true
  if (scheme === 'sensenova') {
    return String(query?.username || '').trim() !== '' && query?.hasPassword === true
  }
  if (scheme === 'zhipu') return query?.hasToken === true
  return true
}

/** 公开形态 → 草稿：密字段一律空串（留空 = 不修改），非密字段回显原值。 */
export function balanceQueryDraftOf(
  query: BalanceQueryPublic | null | undefined,
): Record<BalanceFieldKey, string> {
  return {
    userId: String(query?.userId || ''),
    username: String(query?.username || ''),
    accessToken: '',
    password: '',
    token: '',
  }
}

/**
 * 读草稿改动 → `PATCH /api/accounts/{id}` 的 `balanceQuery` 子对象。
 * 密字段留空 = 不修改；非密字段原样提交（清空 = 显式清掉该非密字段）。
 * 方案没有可填字段（或未知）时返回 null。
 */
export function readBalanceQueryChanges(
  scheme: string | undefined | null,
  values: Record<string, string>,
): Record<string, string> | null {
  const spec = balanceSpecOf(scheme)
  if (!spec || !spec.fields.length) return null
  const patch: Record<string, string> = {}
  for (const field of spec.fields) {
    const next = String(values[field.key] ?? '').trim()
    if (field.secret) {
      if (next) patch[field.key] = next
      continue
    }
    patch[field.key] = next
  }
  return Object.keys(patch).length ? patch : null
}

/** 草稿是否相对公开形态有真实改动（用于禁用「保存查询凭证」按钮）。 */
export function balanceQueryPatchDirty(
  query: BalanceQueryPublic | null | undefined,
  scheme: string | undefined | null,
  values: Record<string, string>,
): boolean {
  const patch = readBalanceQueryChanges(scheme, values)
  if (!patch) return false
  const spec = balanceSpecOf(scheme)
  for (const [key, value] of Object.entries(patch)) {
    const field = spec?.fields.find(item => item.key === key)
    if (field?.secret) return true
    const current = key === 'userId'
      ? String(query?.userId || '')
      : key === 'username'
        ? String(query?.username || '')
        : ''
    if (String(value).trim() !== current.trim()) return true
  }
  return false
}

/** 清除一个已配置的查询凭证密字段（传 null 给后端）。 */
export function balanceQueryClearPatch(key: BalanceFieldKey): { balanceQuery: Record<string, null> } {
  return { balanceQuery: { [key]: null } }
}

/** 把 `readBalanceQueryChanges` 的字段补丁包进 PATCH 的 `balanceQuery` 子对象。 */
export function balanceQueryPatchFor(
  patch: Record<string, string>,
): { balanceQuery: Record<string, string> } {
  return { balanceQuery: patch }
}

/** 自定义提供商账号判据：provider 前缀 `custom-`（提供商被删后残留账号同样适用）。 */
export function isCustomAccountProvider(provider: string | null | undefined): boolean {
  return typeof provider === 'string' && provider.startsWith('custom-')
}

export const ZCODE_PLAN_CODING = 'coding-plan'
export const ZCODE_PLAN_START = 'start-plan'

/** 只有 ZCode 国内版 / 国际版支持「使用套餐」通道选择。 */
export function supportsPlanChannel(provider: string | null | undefined): boolean {
  const id = String(provider || '').trim().toLowerCase()
  return id === 'zcode' || id === 'zcode-intl'
}

/** 后端公开形态缺省时按编码套餐（coding-plan）兜底。 */
export function normalizeZcodePlan(plan: unknown): typeof ZCODE_PLAN_CODING | typeof ZCODE_PLAN_START {
  return String(plan || '').trim() === ZCODE_PLAN_START ? ZCODE_PLAN_START : ZCODE_PLAN_CODING
}

/** 桌面端专用账号（`desktop: true`）不支持明文查看凭证（与桌面 `canRevealCredentials` 一致）。 */
export function canRevealCredentials(account: { desktop?: unknown } | null | undefined): boolean {
  return account?.desktop !== true
}

export type RevealCredentialsPayload =
  | { probe: true }
  | { confirm: true }
  | { password: string }

export function revealProbeRequest(): RevealCredentialsPayload {
  return { probe: true }
}

/**
 * 构造 reveal-credentials 的确认请求：
 * · 开启面板登录密码 → 必须带 `password`（密码原样发送，不做 trim，空/纯空白视为未填）；
 * · 未开启面板登录密码 → 必须显式 `confirm: true`。
 */
export function buildRevealConfirmRequest(
  requiresPassword: boolean,
  password: string,
): { ok: true; request: RevealCredentialsPayload } | { ok: false; error: 'password_required' } {
  if (requiresPassword) {
    if (!String(password || '').trim()) return { ok: false, error: 'password_required' }
    return { ok: true, request: { password } }
  }
  return { ok: true, request: { confirm: true } }
}

export type RevealedCredentialField = {
  key: string
  label: string
  value: string
}

export type RevealCredentialsResponse = {
  requiresPassword?: boolean
  id?: string
  provider?: string
  fields?: RevealedCredentialField[]
}

/** 归一化服务端 fields：丢掉缺 key/value 的畸形项，label 缺省回落到 key。 */
export function normalizeRevealFields(value: unknown): RevealedCredentialField[] {
  if (!Array.isArray(value)) return []
  const out: RevealedCredentialField[] = []
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') continue
    const item = entry as { key?: unknown; label?: unknown; value?: unknown }
    if (typeof item.key !== 'string' || typeof item.value !== 'string') continue
    const key = item.key.trim()
    if (!key) continue
    const label = typeof item.label === 'string' && item.label.trim() ? item.label : key
    out.push({ key, label, value: item.value })
  }
  return out
}

export type RevealErrorKind = 'password' | 'forbidden' | 'not_found' | 'generic'

/** 把 reveal-credentials 的错误映射成稳定的 UI 分类（密码错 / 无权限 / 账号不存在 / 其它）。 */
export function revealErrorKind(status: number, message: string): RevealErrorKind {
  const text = String(message || '')
  if (status === 403 && (text.includes('面板密码') || text.toLowerCase().includes('password'))) {
    return 'password'
  }
  if (status === 401 || status === 403) return 'forbidden'
  if (status === 404) return 'not_found'
  return 'generic'
}

/* ─── 写操作的 PATCH 构造（全部只发必要字段，清除用 null） ─────────── */

export function apiKeyPatch(value: string): { apiKey: string } | null {
  const key = String(value ?? '').trim()
  return key ? { apiKey: key } : null
}

export function apiKeyClearPatch(): { apiKey: null } {
  return { apiKey: null }
}

export function noAuthPatch(next: boolean): { noAuth: boolean } {
  return { noAuth: next }
}

export function balanceTokenPatch(value: string): { balanceToken: string } | null {
  const token = String(value ?? '').trim()
  return token ? { balanceToken: token } : null
}

export function balanceTokenClearPatch(): { balanceToken: null } {
  return { balanceToken: null }
}

export function zcodePlanPatch(plan: string): { zcodePlan: typeof ZCODE_PLAN_CODING | typeof ZCODE_PLAN_START } {
  return { zcodePlan: normalizeZcodePlan(plan) }
}
