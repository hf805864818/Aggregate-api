/**
 * 手机端账号「自定义提供商分组与排序」纯逻辑（N-01）。
 *
 * 与桌面端 `accounts-store.ts` / `accounts-group-order.tsx` / `accounts-group-settings.tsx`
 * 以及服务端 `config/provider_groups.rs`、`core/account_order.rs` 保持同一口径：
 *   · 分组：最多 64 组、名称去首尾空白且不区分大小写唯一（≤48 字）、色标限定 6 种；
 *     指向已删除分组的孤立映射在保存前清理。
 *   · 排序：`GET/PUT /api/accounts/sorting` 读写；默认规则 = 积分到期（支持时开启）+
 *     余额（关）+ 添加时间（关）；规则列表按优先级顺序，缺省键以 on:false 补在末尾。
 *   · 整队重排：`POST /api/accounts/reorder` 的 queue 必须是全部账号的一个排列，
 *     按「提供商顺序 → 组内 priority 升序」展开。
 */

export const PROVIDER_GROUP_COLORS: ReadonlyArray<{ key: string; label: string; hex: string }> = [
  { key: 'blue', label: '蓝色', hex: '#2563eb' },
  { key: 'emerald', label: '绿色', hex: '#10b981' },
  { key: 'amber', label: '琥珀', hex: '#f59e0b' },
  { key: 'violet', label: '紫色', hex: '#8b5cf6' },
  { key: 'rose', label: '玫红', hex: '#f43f5e' },
  { key: 'slate', label: '灰蓝', hex: '#64748b' },
]

export const MAX_PROVIDER_GROUPS = 64
export const MAX_PROVIDER_GROUP_NAME_CHARS = 48
export const UNGROUPED_FILTER = '__ungrouped__'
export const ALL_GROUP_FILTER = 'all'

export type ProviderCustomGroup = {
  id: string
  name: string
  color: string
}

export type ProviderGroupsSettings = {
  groups: ProviderCustomGroup[]
  assignments: Record<string, string>
}

export type AccountSortRuleKey = 'credit' | 'balance' | 'added'

export type AccountSortRule = {
  key: AccountSortRuleKey
  on: boolean
  dir: string
}

export type AccountSorting = {
  updatedAt?: number
  configured?: Record<string, AccountSortRule[]>
  rules?: Record<string, AccountSortRule[]>
  providerOrder?: string[]
  accountOrder?: Record<string, string[]>
  creditSortStates?: Record<string, string>
  balanceSortStates?: Record<string, string>
  [key: string]: unknown
}

export type GroupActionError = {
  ok: false
  reason: 'empty' | 'too_long' | 'duplicate' | 'too_many'
  name?: string
}

const VALID_COLOR_KEYS = new Set(PROVIDER_GROUP_COLORS.map(item => item.key))
const GROUP_ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/
const RULE_KEYS: AccountSortRuleKey[] = ['credit', 'balance', 'added']
const RULE_DIRS: Record<AccountSortRuleKey, string[]> = {
  credit: ['soon', 'late'],
  balance: ['high', 'low'],
  added: ['new', 'old'],
}

export function providerGroupColorHex(color: string | undefined): string {
  return PROVIDER_GROUP_COLORS.find(item => item.key === color)?.hex ?? '#2563eb'
}

export function emptyProviderGroups(): ProviderGroupsSettings {
  return { groups: [], assignments: {} }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/** 归一读侧形态（容错未知字段 / 坏数据 / 重复项），与服务端 from_raw 一致。 */
export function normalizeProviderGroups(raw: unknown): ProviderGroupsSettings {
  if (!isRecord(raw)) return emptyProviderGroups()
  const groups: ProviderCustomGroup[] = []
  const seenIds = new Set<string>()
  const seenNames = new Set<string>()
  const rawGroups = Array.isArray(raw.groups) ? raw.groups : []
  for (const item of rawGroups) {
    if (!isRecord(item)) continue
    if (groups.length >= MAX_PROVIDER_GROUPS) break
    const id = typeof item.id === 'string' ? item.id.trim() : ''
    const name = typeof item.name === 'string' ? item.name.trim() : ''
    if (!GROUP_ID_PATTERN.test(id) || !name) continue
    if ([...name].length > MAX_PROVIDER_GROUP_NAME_CHARS) continue
    if (seenIds.has(id) || seenNames.has(name.toLowerCase())) continue
    seenIds.add(id)
    seenNames.add(name.toLowerCase())
    const color = typeof item.color === 'string' && VALID_COLOR_KEYS.has(item.color) ? item.color : 'blue'
    groups.push({ id, name, color })
  }
  const assignments: Record<string, string> = {}
  if (isRecord(raw.assignments)) {
    for (const [rawProvider, rawGroup] of Object.entries(raw.assignments)) {
      const provider = rawProvider.trim()
      const groupId = typeof rawGroup === 'string' ? rawGroup.trim() : ''
      if (!provider || !groupId) continue
      if (!seenIds.has(groupId)) continue
      assignments[provider] = groupId
    }
  }
  return { groups, assignments }
}

export function cleanAssignments(settings: ProviderGroupsSettings): Record<string, string> {
  const validIds = new Set(settings.groups.map(group => group.id))
  const clean: Record<string, string> = {}
  for (const [provider, groupId] of Object.entries(settings.assignments)) {
    if (groupId && validIds.has(groupId)) clean[provider] = groupId
  }
  return clean
}

export function providerGroupOf(settings: ProviderGroupsSettings, provider: string | undefined | null): string {
  if (!provider) return ''
  const assigned = settings.assignments[provider] || ''
  if (!assigned) return ''
  return settings.groups.some(group => group.id === assigned) ? assigned : ''
}

export function providerGroupMeta(
  settings: ProviderGroupsSettings,
  provider: string | undefined | null,
): ProviderCustomGroup | null {
  const id = providerGroupOf(settings, provider)
  return id ? settings.groups.find(group => group.id === id) || null : null
}

export function makeProviderGroupId(existing: readonly ProviderCustomGroup[], now = Date.now(), rand = Math.random): string {
  const used = new Set(existing.map(group => group.id))
  for (let i = 0; i < 8; i += 1) {
    const suffix = Math.floor(rand() * 36 ** 4).toString(36).padStart(4, '0').slice(0, 4)
    const id = `pg-${now.toString(36)}-${suffix}`
    if (!used.has(id)) return id
  }
  return `pg-${now.toString(36)}-${existing.length + 1}`
}

export function addProviderGroup(
  settings: ProviderGroupsSettings,
  input: { id?: string; name: string; color: string },
): { ok: true; settings: ProviderGroupsSettings } | GroupActionError {
  const name = input.name.trim()
  if (!name) return { ok: false, reason: 'empty' }
  if ([...name].length > MAX_PROVIDER_GROUP_NAME_CHARS) return { ok: false, reason: 'too_long' }
  if (settings.groups.length >= MAX_PROVIDER_GROUPS) return { ok: false, reason: 'too_many' }
  if (settings.groups.some(group => group.name.toLowerCase() === name.toLowerCase())) {
    return { ok: false, reason: 'duplicate', name }
  }
  const id = input.id?.trim() || makeProviderGroupId(settings.groups)
  const color = VALID_COLOR_KEYS.has(input.color) ? input.color : 'blue'
  return {
    ok: true,
    settings: { ...settings, groups: [...settings.groups, { id, name, color }] },
  }
}

export function renameProviderGroup(
  settings: ProviderGroupsSettings,
  groupId: string,
  rawName: string,
): { ok: true; settings: ProviderGroupsSettings } | GroupActionError {
  const name = rawName.trim()
  if (!name) return { ok: false, reason: 'empty' }
  if ([...name].length > MAX_PROVIDER_GROUP_NAME_CHARS) return { ok: false, reason: 'too_long' }
  if (settings.groups.some(group => group.id !== groupId && group.name.toLowerCase() === name.toLowerCase())) {
    return { ok: false, reason: 'duplicate', name }
  }
  return {
    ok: true,
    settings: {
      ...settings,
      groups: settings.groups.map(group => (group.id === groupId ? { ...group, name } : group)),
    },
  }
}

export function deleteProviderGroup(settings: ProviderGroupsSettings, groupId: string): ProviderGroupsSettings {
  const groups = settings.groups.filter(group => group.id !== groupId)
  const assignments: Record<string, string> = {}
  for (const [provider, assigned] of Object.entries(settings.assignments)) {
    if (assigned && assigned !== groupId) assignments[provider] = assigned
  }
  return { groups, assignments }
}

export function assignProviderToGroup(
  settings: ProviderGroupsSettings,
  provider: string,
  groupId: string | null,
): ProviderGroupsSettings {
  const next = { ...settings.assignments }
  if (!groupId || !settings.groups.some(group => group.id === groupId)) delete next[provider]
  else next[provider] = groupId
  return { ...settings, assignments: next }
}

/** 把读侧设置整理成 PUT /api/accounts/provider-groups 的合法 body。 */
export function buildProviderGroupsSavePayload(settings: ProviderGroupsSettings): ProviderGroupsSettings {
  return {
    groups: settings.groups.map(group => ({
      id: group.id.trim(),
      name: group.name.trim(),
      color: VALID_COLOR_KEYS.has(group.color) ? group.color : 'blue',
    })),
    assignments: cleanAssignments(settings),
  }
}

/** 选中的分组筛选失效（分组被删 / 尚未建组）时回落「全部」。 */
export function normalizeGroupFilter(
  filter: string,
  settings: ProviderGroupsSettings,
): string {
  if (!filter || filter === ALL_GROUP_FILTER) return ALL_GROUP_FILTER
  if (!settings.groups.length) return ALL_GROUP_FILTER
  if (filter === UNGROUPED_FILTER) return filter
  return settings.groups.some(group => group.id === filter) ? filter : ALL_GROUP_FILTER
}

export function groupProviderCounts(
  settings: ProviderGroupsSettings,
  providerIds: readonly string[],
): Record<string, number> {
  const counts: Record<string, number> = { [ALL_GROUP_FILTER]: 0, [UNGROUPED_FILTER]: 0 }
  for (const group of settings.groups) counts[group.id] = 0
  for (const provider of providerIds) {
    counts[ALL_GROUP_FILTER] += 1
    const gid = providerGroupOf(settings, provider)
    if (gid) counts[gid] += 1
    else counts[UNGROUPED_FILTER] += 1
  }
  return counts
}

export function providerMatchesGroup(
  settings: ProviderGroupsSettings,
  provider: string | undefined | null,
  groupFilter: string,
): boolean {
  if (!groupFilter || groupFilter === ALL_GROUP_FILTER) return true
  const gid = providerGroupOf(settings, provider)
  if (groupFilter === UNGROUPED_FILTER) return !gid
  return gid === groupFilter
}

/** 按 sorting.providerOrder 重排提供商列表；未登记的提供商按原顺序排在后面。 */
export function orderProviders(providerIds: readonly string[], sorting?: AccountSorting | null): string[] {
  const unique: string[] = []
  const seen = new Set<string>()
  for (const id of providerIds) {
    if (!id || seen.has(id)) continue
    seen.add(id)
    unique.push(id)
  }
  const order = Array.isArray(sorting?.providerOrder) ? sorting!.providerOrder! : []
  const ordered: string[] = []
  const taken = new Set<string>()
  for (const raw of order) {
    const id = String(raw || '')
    if (!id || taken.has(id)) continue
    if (seen.has(id)) {
      ordered.push(id)
      taken.add(id)
    }
  }
  for (const id of unique) {
    if (!taken.has(id)) ordered.push(id)
  }
  return ordered
}

function stablePrioritySort<T extends { priority?: unknown; id?: unknown }>(accounts: readonly T[]): T[] {
  return accounts
    .map((account, index) => ({ account, index, priority: Number(account.priority) || 0 }))
    .sort((a, b) => (a.priority !== b.priority ? a.priority - b.priority : a.index - b.index))
    .map(item => item.account)
}

/**
 * 生成 POST /api/accounts/reorder 的 queue：
 * 必须覆盖全部账号（否则后端以「不是全部账号的排列」拒绝），
 * 提供商按 providerOrder 排列，未出现的提供商按账号中首次出现的顺序补在末尾。
 */
export function buildReorderQueue(
  providerOrder: readonly string[],
  accounts: ReadonlyArray<{ id: string; provider?: string; priority?: unknown }>,
): string[] {
  const sorted = stablePrioritySort(accounts)
  const groups = new Map<string, string[]>()
  for (const account of sorted) {
    const provider = account.provider || 'workbuddy'
    const list = groups.get(provider) || []
    list.push(account.id)
    groups.set(provider, list)
  }
  const result: string[] = []
  const emitted = new Set<string>()
  for (const provider of providerOrder) {
    if (emitted.has(provider) || !groups.has(provider)) continue
    emitted.add(provider)
    result.push(...(groups.get(provider) || []))
  }
  for (const provider of groups.keys()) {
    if (emitted.has(provider)) continue
    emitted.add(provider)
    result.push(...(groups.get(provider) || []))
  }
  return result
}

export function normalizeSortRules(raw: unknown): AccountSortRule[] | null {
  if (!Array.isArray(raw)) return null
  const out: AccountSortRule[] = []
  const seen = new Set<AccountSortRuleKey>()
  for (const item of raw) {
    if (!isRecord(item)) continue
    const key = item.key
    if (key !== 'credit' && key !== 'balance' && key !== 'added') continue
    if (seen.has(key)) continue
    const dir = typeof item.dir === 'string' ? item.dir : ''
    if (!RULE_DIRS[key].includes(dir)) continue
    if (typeof item.on !== 'boolean') continue
    seen.add(key)
    out.push({ key, on: item.on, dir })
  }
  return out
}

/** 默认规则：积分到期（后端声明支持时开启）、余额（关）、添加时间（关）。 */
export function defaultGroupSortRules(provider: string, sorting?: AccountSorting | null): AccountSortRule[] {
  const creditState = sorting?.creditSortStates?.[provider]
  const creditSupported = creditState !== undefined && creditState !== 'unsupported'
  return [
    { key: 'credit', on: creditSupported, dir: 'soon' },
    { key: 'balance', on: false, dir: 'high' },
    { key: 'added', on: false, dir: 'new' },
  ]
}

/** 账号分组设置里展示/提交的有效规则：已保存优先，缺的键以默认规则（on:false）补齐。 */
export function effectiveGroupSortRules(provider: string, sorting?: AccountSorting | null): AccountSortRule[] {
  const defaults = defaultGroupSortRules(provider, sorting)
  const configured = sorting?.configured && Object.prototype.hasOwnProperty.call(sorting.configured, provider)
    ? sorting.configured[provider]
    : undefined
  const saved = normalizeSortRules(configured ?? sorting?.rules?.[provider])
  if (saved && saved.length) {
    const merged = saved.map(rule => ({ ...rule }))
    for (const rule of defaults) {
      if (!merged.some(item => item.key === rule.key)) merged.push({ ...rule, on: false })
    }
    return merged
  }
  return defaults
}

export function hasCustomGroupSort(provider: string, sorting?: AccountSorting | null): boolean {
  return Boolean(sorting?.configured && Object.prototype.hasOwnProperty.call(sorting.configured, provider))
}

export function isSortRuleSupported(
  provider: string,
  rule: AccountSortRule,
  sorting?: AccountSorting | null,
): boolean {
  if (rule.key === 'credit') {
    const state = sorting?.creditSortStates?.[provider]
    return state !== 'unsupported'
  }
  if (rule.key === 'balance') {
    const state = sorting?.balanceSortStates?.[provider]
    return state !== undefined && state !== 'unsupported'
  }
  return true
}

export function moveSortRule(
  rules: readonly AccountSortRule[],
  key: AccountSortRuleKey,
  direction: 'up' | 'down',
): AccountSortRule[] {
  const next = rules.map(rule => ({ ...rule }))
  const index = next.findIndex(rule => rule.key === key)
  if (index < 0) return next
  const to = direction === 'up' ? index - 1 : index + 1
  if (to < 0 || to >= next.length) return next
  const [moved] = next.splice(index, 1)
  next.splice(to, 0, moved)
  return next
}

export function patchSortRule(
  rules: readonly AccountSortRule[],
  key: AccountSortRuleKey,
  patch: Partial<Omit<AccountSortRule, 'key'>>,
): AccountSortRule[] {
  return rules.map(rule => {
    if (rule.key !== key) return { ...rule }
    const next = { ...rule, ...patch }
    if (!RULE_DIRS[next.key].includes(next.dir)) next.dir = RULE_DIRS[next.key][0]
    return next
  })
}

export function activeSortRuleKeys(rules: readonly AccountSortRule[]): AccountSortRuleKey[] {
  return rules.filter(rule => rule.on).map(rule => rule.key)
}

export type ProviderSection<T extends { id: string; provider?: string; priority?: unknown }> = {
  provider: string
  group: ProviderCustomGroup | null
  accounts: T[]
  total: number
}

/** 账号页分组视图：按提供商顺序出段，段内按 priority 升序（稳定），可按自定义分组筛选。 */
export function groupAccountsForView<T extends { id: string; provider?: string; priority?: unknown }>(
  accounts: readonly T[],
  options: {
    sorting?: AccountSorting | null
    groups?: ProviderGroupsSettings | null
    groupFilter?: string
  } = {},
): ProviderSection<T>[] {
  const settings = options.groups || emptyProviderGroups()
  const groupFilter = options.groupFilter || ALL_GROUP_FILTER
  const byProvider = new Map<string, T[]>()
  const encounter: string[] = []
  for (const account of accounts) {
    const provider = account.provider || 'workbuddy'
    if (!byProvider.has(provider)) {
      byProvider.set(provider, [])
      encounter.push(provider)
    }
    byProvider.get(provider)!.push(account)
  }
  const orderedProviders = orderProviders(encounter, options.sorting)
  const sections: ProviderSection<T>[] = []
  for (const provider of orderedProviders) {
    if (!providerMatchesGroup(settings, provider, groupFilter)) continue
    const list = stablePrioritySort(byProvider.get(provider) || [])
    sections.push({
      provider,
      group: providerGroupMeta(settings, provider),
      accounts: list,
      total: list.length,
    })
  }
  return sections
}

export const COLLAPSED_STORAGE_KEY = 'agent2api.mobile.accounts.collapsed'

export function parseCollapsedProviders(raw: string | null | undefined): string[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return [...new Set(parsed.filter((item): item is string => typeof item === 'string' && item.length > 0))]
  } catch {
    return []
  }
}

export function toggleCollapsedProvider(collapsed: readonly string[], provider: string): string[] {
  const set = new Set(collapsed)
  if (set.has(provider)) set.delete(provider)
  else set.add(provider)
  return [...set]
}
