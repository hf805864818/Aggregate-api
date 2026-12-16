/**
 * 手机端「路由分组 / 模型独立路由」纯逻辑（G-14）。
 * 与服务端 `config/routing_groups.rs`、`config/routing_profiles.rs`
 * 以及桌面 `routing-group-form.ts`、`routing-editor-state.ts` 同口径：
 * 不依赖 React / 网络 / i18n，供 node --test 直接导入。
 */

import type {
  RouteAccountOrderMode,
  RouteGroup,
  RouteMember,
  RouteModelChoice,
  RouteProfile,
  RouteWorkspace,
} from './api-routing'

export const ROUTING_MEMBER_LIMIT = 256
export const ROUTING_GROUP_NAME_MAX = 64
export const ROUTING_GROUP_DESCRIPTION_MAX = 500
export const ROUTING_MODEL_MAX = 256
export const ROUTING_MAX_ACCOUNTS = 10_000

export type RouteGroupFields = {
  name: string
  model: string
  description: string
  ownedBy?: string
}

export type RouteAccountLike = {
  id: string
  provider?: string
  name?: string
  displayName?: string
  nickname?: string
  email?: string
  nameCustom?: boolean
  enabled?: boolean
  hasCredentials?: boolean
  priority?: number
}

export type RouteSortingLike = {
  accountOrder?: Record<string, string[] | undefined>
  providerOrder?: string[]
} | null | undefined

const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/

export function accountProvider(account: { provider?: string } | null | undefined): string {
  return account?.provider || 'workbuddy'
}

export function accountDisplayName(account: RouteAccountLike | null | undefined): string {
  if (!account) return ''
  const name = String(account.name || '').trim()
  if (account.nameCustom === true && name) return name
  return (
    String(account.nickname || '').trim()
    || name
    || String(account.displayName || '').trim()
    || String(account.email || '').trim()
    || account.id
  )
}

export function normalizeRouteModel(text: string): string {
  return text.trim().replace(/[A-Z]/g, ch => ch.toLowerCase())
}

export function routeModelKey(model: string): string {
  return model.trim().toLowerCase()
}

export function routeChoiceKey(choice: { provider: string; model: string }): string {
  return `${choice.provider}\u0000${choice.model.trim().toLowerCase()}`
}

export function newRouteId(prefix = 'route'): string {
  const cryptoObj = (globalThis as { crypto?: Crypto }).crypto
  if (cryptoObj && typeof cryptoObj.randomUUID === 'function') return cryptoObj.randomUUID()
  if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
    const bytes = cryptoObj.getRandomValues(new Uint8Array(16))
    return `${prefix}-${Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')}`
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

export function blankRouteGroup(id = newRouteId('group')): RouteGroup {
  return {
    id,
    name: '',
    model: '',
    description: '',
    strategy: 'order',
    sticky: 'auto',
    members: [],
  }
}

export function createRouteMembers(
  choices: Array<Pick<RouteModelChoice, 'provider' | 'model'>>,
  accounts: RouteAccountLike[],
  makeId: () => string = () => newRouteId('member'),
): RouteMember[] {
  return choices.map(choice => ({
    id: makeId(),
    provider: choice.provider,
    model: choice.model,
    included: true,
    accounts: accounts
      .filter(account => accountProvider(account) === choice.provider && account.enabled !== false)
      .map(account => account.id),
    accountOrderMode: 'followGroup',
  }))
}

export function updateRouteGroupFields(group: RouteGroup, fields: Partial<RouteGroupFields>): RouteGroup {
  const next: RouteGroup = structuredClone(group)
  if (fields.name !== undefined) next.name = fields.name
  if (fields.model !== undefined) next.model = fields.model
  if (fields.description !== undefined) next.description = fields.description
  if (fields.ownedBy !== undefined) {
    const owner = fields.ownedBy.trim()
    if (owner) next.ownedBy = owner
    else delete next.ownedBy
  }
  return next
}

export function normalizeRouteGroupForSave(group: RouteGroup): RouteGroup {
  const next: RouteGroup = structuredClone(group)
  next.name = next.name.trim()
  next.model = normalizeRouteModel(next.model)
  next.description = next.description.trim()
  if (next.ownedBy !== undefined) {
    const owner = next.ownedBy.trim()
    if (owner) next.ownedBy = owner
    else delete next.ownedBy
  }
  if (next.matchers && next.matchers.length === 0) delete next.matchers
  if (!next.priority) delete next.priority
  return next
}

export type RouteGroupValidationCode =
  | 'missing_name'
  | 'name_too_long'
  | 'description_too_long'
  | 'owned_by_invalid'
  | 'missing_model'
  | 'model_invalid'
  | 'model_conflict'
  | 'too_many_members'
  | 'duplicate_member'
  | 'member_invalid'
  | 'member_is_group'
  | 'too_many_accounts'
  | 'duplicate_account'

export type RouteGroupValidation = { ok: true } | { ok: false; code: RouteGroupValidationCode }

export function validateRouteGroupDraft(
  group: RouteGroup,
  options: {
    reservedModels?: string[]
    groupModels?: string[]
    originalModel?: string
  } = {},
): RouteGroupValidation {
  const name = group.name.trim()
  if (!name) return { ok: false, code: 'missing_name' }
  if (Array.from(name).length > ROUTING_GROUP_NAME_MAX || CONTROL_CHARS.test(name)) {
    return { ok: false, code: 'name_too_long' }
  }
  if (Array.from(group.description || '').length > ROUTING_GROUP_DESCRIPTION_MAX) {
    return { ok: false, code: 'description_too_long' }
  }
  const owner = (group.ownedBy || '').trim()
  if (owner && (Array.from(owner).length > 64 || CONTROL_CHARS.test(owner))) {
    return { ok: false, code: 'owned_by_invalid' }
  }
  const model = normalizeRouteModel(group.model)
  if (!model) return { ok: false, code: 'missing_model' }
  if (Array.from(model).length > ROUTING_MODEL_MAX || CONTROL_CHARS.test(group.model)) {
    return { ok: false, code: 'model_invalid' }
  }
  const original = normalizeRouteModel(options.originalModel || '')
  const reserved = new Set((options.reservedModels || []).map(routeModelKey))
  if (reserved.has(routeModelKey(model)) && routeModelKey(model) !== routeModelKey(original)) {
    return { ok: false, code: 'model_conflict' }
  }
  if ((group.members || []).length > ROUTING_MEMBER_LIMIT) {
    return { ok: false, code: 'too_many_members' }
  }
  const groupModelKeys = new Set((options.groupModels || []).map(routeModelKey))
  groupModelKeys.add(routeModelKey(model))
  groupModelKeys.add(routeModelKey(original))
  groupModelKeys.delete('')
  const memberIds = new Set<string>()
  const memberPairs = new Set<string>()
  const accountPairs = new Set<string>()
  let accountCount = 0
  for (const member of group.members || []) {
    if (!member.id || memberIds.has(member.id)) return { ok: false, code: 'duplicate_member' }
    memberIds.add(member.id)
    const pair = routeChoiceKey(member)
    if (memberPairs.has(pair)) return { ok: false, code: 'duplicate_member' }
    memberPairs.add(pair)
    if (!member.provider || member.provider.trim() !== member.provider || member.provider.length > 256
      || CONTROL_CHARS.test(member.provider) || !member.model || member.model.trim() !== member.model
      || routeModelKey(member.model).length > ROUTING_MODEL_MAX || CONTROL_CHARS.test(member.model)) {
      return { ok: false, code: 'member_invalid' }
    }
    if (groupModelKeys.has(routeModelKey(member.model))) return { ok: false, code: 'member_is_group' }
    for (const accountId of member.accounts || []) {
      if (!accountId || accountId.length > 256 || CONTROL_CHARS.test(accountId)) {
        return { ok: false, code: 'member_invalid' }
      }
      const accountPair = `${member.id}\u0000${accountId}`
      if (accountPairs.has(accountPair)) return { ok: false, code: 'duplicate_account' }
      accountPairs.add(accountPair)
      accountCount += 1
    }
  }
  if (accountCount > ROUTING_MAX_ACCOUNTS) return { ok: false, code: 'too_many_accounts' }
  return { ok: true }
}

export function routeMemberIncludedCount(group: RouteGroup): number {
  return group.members.filter(member => member.included).length
}

export function activeRouteMembers(group: RouteGroup): RouteMember[] {
  return group.members.filter(member => member.included)
}

function swapById<T>(list: T[], idOf: (item: T) => string, id: string, targetId: string): T[] {
  const from = list.findIndex(item => idOf(item) === id)
  const target = list.findIndex(item => idOf(item) === targetId)
  if (from < 0 || target < 0 || from === target) return list
  // 与桌面 `reorderRoute` 同口径：先取出，再插到目标之后（direction > 0）或之前。
  const next = [...list]
  const [moved] = next.splice(from, 1)
  const at = next.findIndex(item => idOf(item) === targetId)
  next.splice(at + (from < target ? 1 : 0), 0, moved)
  return next
}

export function moveRouteMember(group: RouteGroup, memberId: string, direction: -1 | 1): RouteGroup {
  const peers = activeRouteMembers(group)
  const at = peers.findIndex(member => member.id === memberId)
  if (at < 0) return group
  const target = peers[at + direction]
  if (!target) return group
  const next = structuredClone(group)
  next.members = swapById(next.members, member => member.id, memberId, target.id)
  return next
}

export function setRouteMemberIncluded(group: RouteGroup, memberId: string, included: boolean): RouteGroup {
  const next = structuredClone(group)
  next.members = next.members.map(member => (member.id === memberId ? { ...member, included } : member))
  return next
}

export function removeRouteMember(group: RouteGroup, memberId: string): RouteGroup {
  const next = structuredClone(group)
  next.members = next.members.filter(member => member.id !== memberId)
  return next
}

export function addRouteMembers(group: RouteGroup, members: RouteMember[]): RouteGroup {
  const next = structuredClone(group)
  const existing = new Set(next.members.map(routeChoiceKey))
  for (const member of members) {
    if (next.members.length >= ROUTING_MEMBER_LIMIT) break
    const key = routeChoiceKey(member)
    if (existing.has(key)) continue
    existing.add(key)
    next.members.push(member)
  }
  return next
}

export function editRouteMember(
  group: RouteGroup,
  memberId: string,
  mutate: (member: RouteMember) => RouteMember,
): RouteGroup {
  const next = structuredClone(group)
  next.members = next.members.map(member => (member.id === memberId ? mutate(structuredClone(member)) : member))
  return next
}

export function memberAccountOrderMode(member: RouteMember): RouteAccountOrderMode {
  return member.accountOrderMode === 'manual' ? 'manual' : 'followGroup'
}

export function orderedMemberAccounts(
  member: RouteMember,
  accounts: RouteAccountLike[],
  sorting?: RouteSortingLike,
): { joined: string[]; excluded: string[] } {
  const provider = member.provider
  const available = accounts.filter(account => accountProvider(account) === provider)
  const joinedSet = new Set(member.accounts)
  const followGroup = memberAccountOrderMode(member) === 'followGroup'
  const liveOrder = followGroup ? sorting?.accountOrder?.[provider] : undefined
  let joined = [...member.accounts]
  if (liveOrder?.length) {
    const rank = new Map(liveOrder.map((id, index) => [id, index]))
    joined = [...joined].sort(
      (a, b) => (rank.get(a) ?? Number.MAX_SAFE_INTEGER) - (rank.get(b) ?? Number.MAX_SAFE_INTEGER),
    )
  }
  const excluded = available.map(account => account.id).filter(id => !joinedSet.has(id))
  return { joined, excluded }
}

export function toggleMemberAccount(member: RouteMember, accountId: string): RouteMember {
  const next = structuredClone(member)
  next.accounts = next.accounts.includes(accountId)
    ? next.accounts.filter(id => id !== accountId)
    : [...next.accounts, accountId]
  return next
}

export function moveMemberAccount(member: RouteMember, accountId: string, direction: -1 | 1): RouteMember {
  const next = structuredClone(member)
  const at = next.accounts.indexOf(accountId)
  const target = at + direction
  if (at < 0 || target < 0 || target >= next.accounts.length) return next
  ;[next.accounts[at], next.accounts[target]] = [next.accounts[target], next.accounts[at]]
  return next
}

export function setMemberAccountOrderMode(
  member: RouteMember,
  mode: RouteAccountOrderMode,
  sorting?: RouteSortingLike,
): RouteMember {
  const next = structuredClone(member)
  next.accountOrderMode = mode === 'manual' ? 'manual' : 'followGroup'
  if (next.accountOrderMode === 'manual') {
    const liveOrder = sorting?.accountOrder?.[member.provider]
    if (liveOrder?.length) {
      const rank = new Map(liveOrder.map((id, index) => [id, index]))
      next.accounts = [...next.accounts].sort(
        (a, b) => (rank.get(a) ?? Number.MAX_SAFE_INTEGER) - (rank.get(b) ?? Number.MAX_SAFE_INTEGER),
      )
    }
  }
  return next
}

export function groupCallExample(group: RouteGroup, baseUrl: string): string {
  const base = (baseUrl || 'http://127.0.0.1:3065').replace(/\/+$/, '')
  const model = normalizeRouteModel(group.model) || 'route-group'
  return [
    `curl "${base}/v1/chat/completions" \\`,
    '  -H "Authorization: Bearer $GATEWAY_KEY" \\',
    '  -H "Content-Type: application/json" \\',
    `  -d '{"model":"${model}","messages":[{"role":"user","content":"Hello"}]}'`,
  ].join('\n')
}

/* ─── 模型独立路由（RoutingProfile） ───────────────────────── */

export function cloneProfile(profile: RouteProfile): RouteProfile {
  const next: RouteProfile = {
    providers: [...(profile.providers || [])],
    disabledProviders: [...(profile.disabledProviders || [])],
    accountOrder: Object.fromEntries(
      Object.entries(profile.accountOrder || {}).map(([provider, ids]) => [provider, [...(ids || [])]]),
    ),
    excludedAccounts: [...(profile.excludedAccounts || [])],
  }
  if (profile.providerScope) next.providerScope = profile.providerScope
  if (profile.accountOrderMode && Object.keys(profile.accountOrderMode).length) {
    next.accountOrderMode = { ...profile.accountOrderMode }
  }
  if (profile.strategy) next.strategy = profile.strategy
  if (profile.sticky) next.sticky = profile.sticky
  if (profile.priority) next.priority = profile.priority
  return next
}

export function profileDirty(profile: RouteProfile | null, baseline: RouteProfile | null): boolean {
  if (!profile || !baseline) return Boolean(profile !== baseline)
  return stableStringify(profile) !== stableStringify(baseline)
}

export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(item => stableStringify(item)).join(',')}]`
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`).join(',')}}`
  }
  return JSON.stringify(value)
}

export function profileProviderScope(profile: RouteProfile): 'all' | 'selected' {
  return profile.providerScope === 'all' ? 'all' : 'selected'
}

export function profileProviderIncluded(profile: RouteProfile, provider: string): boolean {
  return (profileProviderScope(profile) === 'all' || profile.providers.includes(provider))
    && !profile.disabledProviders.includes(provider)
}

function ensureProvider(profile: RouteProfile, provider: string, accounts: RouteAccountLike[]): void {
  if (!profile.providers.includes(provider)) profile.providers.push(provider)
  const providerAccounts = accounts.filter(account => accountProvider(account) === provider).map(account => account.id)
  const existing = profile.accountOrder[provider] || []
  profile.accountOrder[provider] = [...new Set([...existing, ...providerAccounts])]
}

export function orderedProfileProviders(profile: RouteProfile, providerIds: string[]): string[] {
  const result: string[] = []
  const push = (id: string) => {
    if (id && !result.includes(id)) result.push(id)
  }
  for (const id of profile.providers || []) if (providerIds.includes(id)) push(id)
  for (const id of providerIds) push(id)
  for (const id of profile.providers || []) push(id)
  for (const id of profile.disabledProviders || []) push(id)
  return result
}

export function buildIndependentProfile(workspace: RouteWorkspace): RouteProfile {
  const profile = cloneProfile(workspace.profile || {
    providers: [],
    disabledProviders: [],
    accountOrder: {},
    excludedAccounts: [],
  })
  if (!profile.providerScope) profile.providerScope = 'all'
  if (profile.providerScope === 'selected') {
    profile.disabledProviders = profile.disabledProviders.filter(id => profile.providers.includes(id))
  }
  profile.excludedAccounts = profile.excludedAccounts.filter(id => workspace.accounts.some(account => account.id === id))
  const modes = { ...(profile.accountOrderMode || {}) }
  for (const provider of workspace.providers || []) {
    if (!profile.providers.includes(provider.id)) {
      profile.providers.push(provider.id)
      if (profile.providerScope === 'selected') profile.disabledProviders.push(provider.id)
    }
    modes[provider.id] = 'followGroup'
    if (!profile.accountOrder[provider.id]) {
      profile.accountOrder[provider.id] = workspace.accounts
        .filter(account => accountProvider(account) === provider.id)
        .sort((left, right) => Number(left.priority ?? 0) - Number(right.priority ?? 0))
        .map(account => account.id)
    }
  }
  profile.accountOrderMode = modes
  return profile
}

export function setProfileProviderIncluded(
  profile: RouteProfile,
  provider: string,
  included: boolean,
  accounts: RouteAccountLike[],
): RouteProfile {
  const next = cloneProfile(profile)
  ensureProvider(next, provider, accounts)
  if (included) {
    next.disabledProviders = next.disabledProviders.filter(id => id !== provider)
  } else if (!next.disabledProviders.includes(provider)) {
    next.disabledProviders.push(provider)
  }
  return next
}

export function moveProfileProvider(
  profile: RouteProfile,
  provider: string,
  direction: -1 | 1,
  providerIds: string[],
  accounts: RouteAccountLike[],
): RouteProfile {
  const next = cloneProfile(profile)
  const ordered = orderedProfileProviders(next, providerIds)
  if (!profileProviderIncluded(next, provider)) return next
  for (const id of ordered) {
    if (profileProviderIncluded(next, id)) ensureProvider(next, id, accounts)
  }
  const peers = orderedProfileProviders(next, providerIds).filter(id => profileProviderIncluded(next, id))
  const at = peers.indexOf(provider)
  const target = peers[at + direction]
  if (at < 0 || !target) return next
  next.providers = swapById(next.providers, id => id, provider, target)
  return next
}

export function profileProviderOrderMode(profile: RouteProfile, provider: string): RouteAccountOrderMode {
  const explicit = profile.accountOrderMode?.[provider]
  if (explicit === 'manual' || explicit === 'followGroup') return explicit
  return profile.accountOrder?.[provider]?.length ? 'manual' : 'followGroup'
}

export function completeProviderAccountOrder(
  profile: RouteProfile,
  provider: string,
  accounts: RouteAccountLike[],
  sorting?: RouteSortingLike,
): string[] {
  const providerAccounts = accounts
    .filter(account => accountProvider(account) === provider)
    .map(account => account.id)
  const followGroup = profileProviderOrderMode(profile, provider) === 'followGroup'
  const liveOrder = followGroup ? sorting?.accountOrder?.[provider] || [] : []
  const existing = profile.accountOrder?.[provider] || []
  return [...new Set([...liveOrder, ...existing, ...providerAccounts])]
}

export function profileAccountIncluded(profile: RouteProfile, accountId: string): boolean {
  return !profile.excludedAccounts.includes(accountId)
}

export function toggleProfileAccount(
  profile: RouteProfile,
  provider: string,
  accountId: string,
  accounts: RouteAccountLike[],
  sorting?: RouteSortingLike,
): RouteProfile {
  const next = cloneProfile(profile)
  ensureProvider(next, provider, accounts)
  next.accountOrder[provider] = completeProviderAccountOrder(next, provider, accounts, sorting)
  if (next.excludedAccounts.includes(accountId)) {
    next.excludedAccounts = next.excludedAccounts.filter(id => id !== accountId)
  } else {
    next.excludedAccounts.push(accountId)
  }
  return next
}

export function moveProfileAccount(
  profile: RouteProfile,
  provider: string,
  accountId: string,
  direction: -1 | 1,
  accounts: RouteAccountLike[],
  sorting?: RouteSortingLike,
): RouteProfile {
  const next = cloneProfile(profile)
  ensureProvider(next, provider, accounts)
  const order = completeProviderAccountOrder(next, provider, accounts, sorting)
  next.accountOrder[provider] = order
  const excluded = new Set(next.excludedAccounts)
  const peers = order.filter(id => excluded.has(id) === excluded.has(accountId))
  const at = peers.indexOf(accountId)
  const target = peers[at + direction]
  if (at < 0 || !target) return next
  next.accountOrder[provider] = swapById(order, id => id, accountId, target)
  return next
}

export function setProfileAccountOrderMode(
  profile: RouteProfile,
  provider: string,
  mode: RouteAccountOrderMode,
  accounts: RouteAccountLike[],
  sorting?: RouteSortingLike,
): RouteProfile {
  const next = cloneProfile(profile)
  ensureProvider(next, provider, accounts)
  const modes = { ...(next.accountOrderMode || {}) }
  modes[provider] = mode === 'manual' ? 'manual' : 'followGroup'
  next.accountOrderMode = modes
  if (modes[provider] === 'manual') {
    const liveOrder = sorting?.accountOrder?.[provider] || []
    const providerAccounts = accounts
      .filter(account => accountProvider(account) === provider)
      .map(account => account.id)
    next.accountOrder[provider] = [...new Set([...liveOrder, ...(next.accountOrder[provider] || []), ...providerAccounts])]
  }
  return next
}

export function setProfileRule(
  profile: RouteProfile,
  key: 'strategy' | 'sticky' | 'priority',
  value: string | undefined,
): RouteProfile {
  const next = cloneProfile(profile)
  if (value) next[key] = value
  else delete next[key]
  return next
}

export function setProfileScope(
  profile: RouteProfile,
  scope: 'all' | 'selected',
  allProviders: string[],
): RouteProfile {
  const next = cloneProfile(profile)
  const union = [...new Set([...next.providers, ...allProviders])]
  const excluded = union.filter(id => !profileProviderIncluded(profile, id))
  next.providerScope = scope
  next.providers = union
  next.disabledProviders = excluded
  return next
}

export function profileParticipants(profile: RouteProfile, accounts: RouteAccountLike[]): RouteAccountLike[] {
  return accounts.filter(account => profileProviderIncluded(profile, accountProvider(account))
    && !profile.excludedAccounts.includes(account.id))
}

export function buildProfileSavePayload(model: string, profile: RouteProfile, revision: string) {
  return { model, profile, revision }
}

export function buildProfileDeletePayload(model: string, revision: string) {
  return { model, profile: null as null, revision }
}

export function sortRoutingModels(
  models: readonly string[],
  lastUsed?: Record<string, number> | null,
): string[] {
  const usage = new Map<string, number>()
  for (const [model, at] of Object.entries(lastUsed || {})) {
    if (!Number.isFinite(at) || at <= 0) continue
    const key = model.trim().toLowerCase()
    usage.set(key, Math.max(usage.get(key) || 0, at))
  }
  return models
    .map(model => {
      const key = model.trim().toLowerCase()
      return { model, key, at: usage.get(key) || 0 }
    })
    .sort((left, right) => right.at - left.at || (left.key < right.key ? -1 : left.key > right.key ? 1 : 0))
    .map(item => item.model)
}
