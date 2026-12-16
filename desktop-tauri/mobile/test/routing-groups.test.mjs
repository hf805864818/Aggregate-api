// 手机端「路由分组 / 模型独立路由」纯逻辑单测（G-14）。
// 跑法：node --test desktop-tauri/mobile/test/routing-groups.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'

register('./ts-resolve-hook.mjs', import.meta.url)

const {
  accountDisplayName,
  accountProvider,
  activeRouteMembers,
  addRouteMembers,
  blankRouteGroup,
  buildIndependentProfile,
  buildProfileDeletePayload,
  buildProfileSavePayload,
  cloneProfile,
  completeProviderAccountOrder,
  createRouteMembers,
  editRouteMember,
  groupCallExample,
  moveMemberAccount,
  moveProfileAccount,
  moveProfileProvider,
  moveRouteMember,
  normalizeRouteGroupForSave,
  normalizeRouteModel,
  orderedMemberAccounts,
  orderedProfileProviders,
  profileDirty,
  profileParticipants,
  profileProviderIncluded,
  profileProviderOrderMode,
  removeRouteMember,
  routeChoiceKey,
  routeModelKey,
  setMemberAccountOrderMode,
  setProfileAccountOrderMode,
  setProfileProviderIncluded,
  setProfileRule,
  setProfileScope,
  setRouteMemberIncluded,
  sortRoutingModels,
  toggleMemberAccount,
  toggleProfileAccount,
  updateRouteGroupFields,
  validateRouteGroupDraft,
} = await import('../src/core/routing-groups.ts')

const accounts = [
  { id: 'a1', provider: 'workbuddy', name: '主号', enabled: true, priority: 2 },
  { id: 'a2', provider: 'workbuddy', name: '小号', enabled: false, priority: 1 },
  { id: 'a3', provider: 'workbuddy', name: '备用', enabled: true, priority: 0 },
  { id: 'g1', provider: 'gemini', email: 'g@example.com', enabled: true, priority: 1 },
]

const baseGroup = (over = {}) => ({
  ...blankRouteGroup('grp-1'),
  name: '日常省钱',
  model: 'budget-chat',
  description: '混合入口',
  strategy: 'order',
  sticky: 'auto',
  members: [],
  ...over,
})

test('routing_groups_helpers_normalize_and_display', () => {
  assert.equal(normalizeRouteModel('  DeepSeek-V4.1-Flash '), 'deepseek-v4.1-flash')
  assert.equal(routeModelKey(' Model-X '), 'model-x')
  assert.equal(accountProvider({ provider: '' }), 'workbuddy')
  assert.equal(accountProvider({ provider: 'gemini' }), 'gemini')
  assert.equal(accountDisplayName({ id: 'x', nickname: '昵称', name: '名字' }), '昵称')
  assert.equal(accountDisplayName({ id: 'x', name: '自定义', nameCustom: true, nickname: '昵称' }), '自定义')
  assert.equal(accountDisplayName({ id: 'x', email: 'a@b.c' }), 'a@b.c')
  assert.equal(accountDisplayName({ id: 'only-id' }), 'only-id')
  assert.equal(routeChoiceKey({ provider: 'p', model: ' M ' }), 'p\u0000m')
})

test('routing_groups_create_members_only_takes_enabled_provider_accounts', () => {
  let n = 0
  const members = createRouteMembers(
    [{ provider: 'workbuddy', model: 'deepseek-chat' }, { provider: 'gemini', model: 'gemini-pro' }],
    accounts,
    () => `m${++n}`,
  )
  assert.deepEqual(members, [
    { id: 'm1', provider: 'workbuddy', model: 'deepseek-chat', included: true, accounts: ['a1', 'a3'], accountOrderMode: 'followGroup' },
    { id: 'm2', provider: 'gemini', model: 'gemini-pro', included: true, accounts: ['g1'], accountOrderMode: 'followGroup' },
  ])
})

test('routing_groups_validate_fields_and_reserved_models', () => {
  const group = baseGroup()
  assert.deepEqual(validateRouteGroupDraft(group), { ok: true })
  assert.equal(validateRouteGroupDraft({ ...group, name: '   ' }).code, 'missing_name')
  assert.equal(validateRouteGroupDraft({ ...group, name: 'x'.repeat(65) }).code, 'name_too_long')
  assert.equal(validateRouteGroupDraft({ ...group, description: 'x'.repeat(501) }).code, 'description_too_long')
  assert.equal(validateRouteGroupDraft({ ...group, model: '  ' }).code, 'missing_model')
  assert.equal(validateRouteGroupDraft({ ...group, model: 'a'.repeat(257) }).code, 'model_invalid')
  assert.equal(
    validateRouteGroupDraft({ ...group, model: 'other' }, { reservedModels: ['other'], originalModel: '' }).code,
    'model_conflict',
  )
  // 保留原名不算冲突
  assert.deepEqual(
    validateRouteGroupDraft(
      { ...group, model: 'budget-chat' },
      { reservedModels: ['budget-chat', 'other'], originalModel: 'budget-chat' },
    ),
    { ok: true },
  )
})

test('routing_groups_validate_members_rules', () => {
  const group = baseGroup({
    members: [
      { id: 'm1', provider: 'workbuddy', model: 'deepseek-chat', included: true, accounts: ['a1'] },
      { id: 'm2', provider: 'workbuddy', model: 'DEEPSEEK-CHAT', included: true, accounts: [] },
    ],
  })
  assert.equal(validateRouteGroupDraft(group).code, 'duplicate_member')
  const selfRef = baseGroup({
    members: [{ id: 'm1', provider: 'workbuddy', model: 'budget-chat', included: true, accounts: [] }],
  })
  assert.equal(validateRouteGroupDraft(selfRef).code, 'member_is_group')
  const otherGroupRef = baseGroup({
    members: [{ id: 'm1', provider: 'workbuddy', model: 'other-group', included: true, accounts: [] }],
  })
  assert.equal(
    validateRouteGroupDraft(otherGroupRef, { groupModels: ['budget-chat', 'other-group'] }).code,
    'member_is_group',
  )
  const badMember = baseGroup({
    members: [{ id: 'm1', provider: ' workbuddy', model: 'deepseek-chat', included: true, accounts: [] }],
  })
  assert.equal(validateRouteGroupDraft(badMember).code, 'member_invalid')
  const dupAccounts = baseGroup({
    members: [{ id: 'm1', provider: 'workbuddy', model: 'deepseek-chat', included: true, accounts: ['a1', 'a1'] }],
  })
  assert.equal(validateRouteGroupDraft(dupAccounts).code, 'duplicate_account')
})

test('routing_groups_member_ordering_moves_only_included_peers', () => {
  const group = baseGroup({
    members: [
      { id: 'm1', provider: 'workbuddy', model: 'a', included: true, accounts: [] },
      { id: 'm2', provider: 'workbuddy', model: 'b', included: false, accounts: [] },
      { id: 'm3', provider: 'gemini', model: 'c', included: true, accounts: [] },
      { id: 'm4', provider: 'gemini', model: 'd', included: true, accounts: [] },
    ],
  })
  assert.deepEqual(activeRouteMembers(group).map(m => m.id), ['m1', 'm3', 'm4'])
  const moved = moveRouteMember(group, 'm3', -1)
  assert.deepEqual(moved.members.map(m => m.id), ['m3', 'm1', 'm2', 'm4'])
  assert.deepEqual(activeRouteMembers(moved).map(m => m.id), ['m3', 'm1', 'm4'])
  assert.deepEqual(moveRouteMember(group, 'm1', -1).members.map(m => m.id), group.members.map(m => m.id))
  assert.deepEqual(moveRouteMember(group, 'm4', 1).members.map(m => m.id), group.members.map(m => m.id))
  // 首尾次序反转仍只交换两个参与成员
  const moved2 = moveRouteMember(group, 'm1', 1)
  assert.deepEqual(moved2.members.map(m => m.id), ['m2', 'm3', 'm1', 'm4'])
})

test('routing_groups_member_crud_and_account_toggles', () => {
  let group = baseGroup({
    members: [{ id: 'm1', provider: 'workbuddy', model: 'deepseek-chat', included: true, accounts: ['a1'] }],
  })
  group = editRouteMember(group, 'm1', member => toggleMemberAccount(member, 'a3'))
  assert.deepEqual(group.members[0].accounts, ['a1', 'a3'])
  group = editRouteMember(group, 'm1', member => toggleMemberAccount(member, 'a1'))
  assert.deepEqual(group.members[0].accounts, ['a3'])
  group = editRouteMember(group, 'm1', member => moveMemberAccount(member, 'a3', -1))
  assert.deepEqual(group.members[0].accounts, ['a3'])
  group = editRouteMember(group, 'm1', member => ({ ...member, accounts: ['a1', 'a3'] }))
  group = editRouteMember(group, 'm1', member => moveMemberAccount(member, 'a3', -1))
  assert.deepEqual(group.members[0].accounts, ['a3', 'a1'])
  group = setRouteMemberIncluded(group, 'm1', false)
  assert.equal(group.members[0].included, false)
  group = setRouteMemberIncluded(group, 'm1', true)
  group = addRouteMembers(group, [
    { id: 'm2', provider: 'gemini', model: 'gemini-pro', included: true, accounts: ['g1'] },
    { id: 'm3', provider: 'workbuddy', model: 'deepseek-chat', included: true, accounts: [] },
  ])
  assert.deepEqual(group.members.map(m => m.id), ['m1', 'm2'])
  group = removeRouteMember(group, 'm1')
  assert.deepEqual(group.members.map(m => m.id), ['m2'])
})

test('routing_groups_member_account_order_follows_sorting_or_manual', () => {
  const member = {
    id: 'm1',
    provider: 'workbuddy',
    model: 'deepseek-chat',
    included: true,
    accounts: ['a1', 'a3'],
    accountOrderMode: 'followGroup',
  }
  const sorting = { accountOrder: { workbuddy: ['a3', 'a2', 'a1'] } }
  const view = orderedMemberAccounts(member, accounts, sorting)
  assert.deepEqual(view.joined, ['a3', 'a1'])
  assert.deepEqual(view.excluded, ['a2'])
  const manual = setMemberAccountOrderMode(member, 'manual', sorting)
  assert.equal(manual.accountOrderMode, 'manual')
  assert.deepEqual(manual.accounts, ['a3', 'a1'])
  assert.deepEqual(orderedMemberAccounts(manual, accounts, sorting).joined, ['a3', 'a1'])
  const withExcluded = { ...manual, accounts: ['a3'] }
  assert.deepEqual(orderedMemberAccounts(withExcluded, accounts, sorting).excluded, ['a1', 'a2'])
  // 恢复跟随组：回到 liveOrder 排序
  const back = setMemberAccountOrderMode(manual, 'followGroup', sorting)
  assert.deepEqual(orderedMemberAccounts(back, accounts, sorting).joined, ['a3', 'a1'])
})

test('routing_groups_save_normalization_and_call_example', () => {
  const group = baseGroup({
    name: ' 日常省钱 ',
    model: ' Budget-Chat ',
    description: '  说明  ',
    ownedBy: '   ',
    priority: '',
    matchers: [],
    members: [{ id: 'm1', provider: 'workbuddy', model: 'deepseek-chat', included: true, accounts: ['a1'] }],
  })
  const normalized = normalizeRouteGroupForSave(group)
  assert.equal(normalized.name, '日常省钱')
  assert.equal(normalized.model, 'budget-chat')
  assert.equal(normalized.description, '说明')
  assert.equal('ownedBy' in normalized, false)
  assert.equal('priority' in normalized, false)
  assert.equal('matchers' in normalized, false)
  const updated = updateRouteGroupFields(normalized, { ownedBy: ' openai ' })
  assert.equal(updated.ownedBy, 'openai')
  const snippet = groupCallExample(normalized, 'http://127.0.0.1:3065/')
  assert.match(snippet, /curl "http:\/\/127\.0\.0\.1:3065\/v1\/chat\/completions"/)
  assert.match(snippet, /"model":"budget-chat"/)
})

const workspace = () => ({
  model: 'deepseek-chat',
  customized: false,
  configuredModels: [],
  models: ['deepseek-chat', 'gemini-pro'],
  profile: {
    providerScope: 'selected',
    providers: ['workbuddy'],
    disabledProviders: [],
    accountOrder: { workbuddy: ['a1', 'a3'] },
    excludedAccounts: [],
    strategy: 'order',
    sticky: 'auto',
  },
  providers: [
    { id: 'workbuddy', label: 'WorkBuddy', accountCount: 3, available: true },
    { id: 'gemini', label: 'Gemini', accountCount: 1, available: true },
  ],
  accounts,
  sorting: {
    accountOrder: { workbuddy: ['a3', 'a1'] },
    rules: {},
  },
  revision: 'rev-1',
})

test('routing_profile_independent_create_defaults_and_save_payload', () => {
  const ws = workspace()
  const profile = buildIndependentProfile(ws)
  assert.equal(profile.providerScope, 'selected')
  assert.deepEqual(profile.providers, ['workbuddy', 'gemini'])
  assert.deepEqual(profile.accountOrderMode, { workbuddy: 'followGroup', gemini: 'followGroup' })
  assert.deepEqual(profile.accountOrder.gemini, ['g1'])
  // 已有顺序保留
  assert.deepEqual(profile.accountOrder.workbuddy, ['a1', 'a3'])
  assert.ok(profile.excludedAccounts.every(id => accounts.some(account => account.id === id)))
  // selected 下新增 gemini 默认停用
  assert.deepEqual(profile.disabledProviders, ['gemini'])
  assert.equal(profileProviderIncluded(profile, 'gemini'), false)
  assert.equal(profileProviderIncluded(profile, 'workbuddy'), true)
  const payload = buildProfileSavePayload('deepseek-chat', profile, 'rev-1')
  assert.equal(payload.model, 'deepseek-chat')
  assert.equal(payload.revision, 'rev-1')
  assert.equal(payload.profile.providerScope, 'selected')
  const del = buildProfileDeletePayload('deepseek-chat', 'rev-1')
  assert.deepEqual(del, { model: 'deepseek-chat', profile: null, revision: 'rev-1' })
  assert.equal(profileDirty(cloneProfile(profile), profile), false)
  assert.equal(profileDirty(setProfileRule(profile, 'strategy', 'rotate'), profile), true)
})

test('routing_profile_provider_scope_and_participation', () => {
  const profile = buildIndependentProfile(workspace())
  const joined = setProfileProviderIncluded(profile, 'gemini', true, accounts)
  assert.equal(profileProviderIncluded(joined, 'gemini'), true)
  assert.deepEqual(joined.disabledProviders, [])
  const left = setProfileProviderIncluded(joined, 'workbuddy', false, accounts)
  assert.equal(profileProviderIncluded(left, 'workbuddy'), false)
  assert.deepEqual(left.disabledProviders, ['workbuddy'])
  assert.equal(left.accountOrder.workbuddy.includes('a1'), true)
  assert.deepEqual(profileParticipants(left, accounts).map(a => a.id), ['g1'])
  const allScope = setProfileScope(left, 'all', ['workbuddy', 'gemini'])
  assert.equal(allScope.providerScope, 'all')
  assert.deepEqual(allScope.providers, ['workbuddy', 'gemini'])
  assert.deepEqual(allScope.disabledProviders, ['workbuddy'])
  // 规则继承：传空串即删除字段
  const inherit = setProfileRule(setProfileRule(allScope, 'sticky', undefined), 'priority', undefined)
  assert.equal('sticky' in inherit, false)
  assert.equal('priority' in inherit, false)
})

test('routing_profile_provider_ordering_swaps_included_peers', () => {
  const base = {
    providerScope: 'all',
    providers: ['workbuddy', 'gemini', 'other'],
    disabledProviders: ['other'],
    accountOrder: {},
    excludedAccounts: [],
  }
  const providerIds = ['workbuddy', 'gemini', 'other']
  assert.deepEqual(orderedProfileProviders(base, providerIds), ['workbuddy', 'gemini', 'other'])
  const down = moveProfileProvider(base, 'workbuddy', 1, providerIds, accounts)
  assert.deepEqual(down.providers, ['gemini', 'workbuddy', 'other'])
  const up = moveProfileProvider(down, 'workbuddy', -1, providerIds, accounts)
  assert.deepEqual(up.providers, ['workbuddy', 'gemini', 'other'])
  // 禁用提供商不参与交换
  assert.deepEqual(moveProfileProvider(base, 'gemini', 1, providerIds, accounts).providers, base.providers)
  // 参与提供商会被补进 providers
  assert.ok(down.providers.includes('gemini'))
})

test('routing_profile_account_order_modes_and_moves', () => {
  const profile = buildIndependentProfile(workspace())
  assert.equal(profileProviderOrderMode(profile, 'workbuddy'), 'followGroup')
  const followOrder = completeProviderAccountOrder(profile, 'workbuddy', accounts, { accountOrder: { workbuddy: ['a3', 'a1'] } })
  assert.deepEqual(followOrder, ['a3', 'a1', 'a2'])
  // 跟随组时改为手动：沿用当前排序作为起点
  const manual = setProfileAccountOrderMode(profile, 'workbuddy', 'manual', accounts, { accountOrder: { workbuddy: ['a3', 'a1'] } })
  assert.equal(profileProviderOrderMode(manual, 'workbuddy'), 'manual')
  assert.deepEqual(manual.accountOrder.workbuddy, ['a3', 'a1', 'a2'])
  // 手动下调顺序：a1 与 a3 交换
  const moved = moveProfileAccount(manual, 'workbuddy', 'a3', 1, accounts, { accountOrder: { workbuddy: ['a3', 'a1'] } })
  assert.deepEqual(moved.accountOrder.workbuddy, ['a1', 'a3', 'a2'])
  // 排除账号：只在同参与状态的同伴间移动
  const excluded = toggleProfileAccount(manual, 'workbuddy', 'a1', accounts, { accountOrder: { workbuddy: ['a3', 'a1'] } })
  assert.deepEqual(excluded.excludedAccounts, ['a1'])
  const movedExcluded = moveProfileAccount(excluded, 'workbuddy', 'a1', 1, accounts, { accountOrder: { workbuddy: ['a3', 'a1'] } })
  assert.deepEqual(movedExcluded.accountOrder.workbuddy, ['a3', 'a1', 'a2'])
  const movedActive = moveProfileAccount(excluded, 'workbuddy', 'a3', 1, accounts, { accountOrder: { workbuddy: ['a3', 'a1'] } })
  assert.deepEqual(movedActive.accountOrder.workbuddy, ['a1', 'a2', 'a3'])
  assert.deepEqual(movedActive.accountOrder.workbuddy.filter(id => id !== 'a1'), ['a2', 'a3'])
  const unexcluded = toggleProfileAccount(excluded, 'workbuddy', 'a1', accounts, {})
  assert.deepEqual(unexcluded.excludedAccounts, [])
})

test('routing_profile_sort_models_uses_last_used_then_name', () => {
  const models = ['zeta', 'Alpha', 'beta', 'gamma']
  const sorted = sortRoutingModels(models, { gamma: 100, BETA: 50, zeta: 0 })
  assert.deepEqual(sorted, ['gamma', 'beta', 'Alpha', 'zeta'])
  assert.deepEqual(sortRoutingModels(models, null), ['Alpha', 'beta', 'gamma', 'zeta'])
})
