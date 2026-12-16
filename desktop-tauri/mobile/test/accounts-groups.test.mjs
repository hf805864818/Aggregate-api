// 手机端账号「自定义提供商分组与排序」纯逻辑单测（N-01）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'

register('./ts-resolve-hook.mjs', import.meta.url)

const {
  ALL_GROUP_FILTER,
  UNGROUPED_FILTER,
  addProviderGroup,
  assignProviderToGroup,
  buildProviderGroupsSavePayload,
  buildReorderQueue,
  defaultGroupSortRules,
  deleteProviderGroup,
  effectiveGroupSortRules,
  groupAccountsForView,
  groupProviderCounts,
  hasCustomGroupSort,
  isSortRuleSupported,
  moveSortRule,
  normalizeGroupFilter,
  normalizeProviderGroups,
  orderProviders,
  parseCollapsedProviders,
  patchSortRule,
  providerGroupColorHex,
  providerGroupMeta,
  providerGroupOf,
  providerMatchesGroup,
  renameProviderGroup,
  toggleCollapsedProvider,
} = await import('../src/core/accounts-groups.ts')

test('accounts_groups_normalize_cleans_bad_data', () => {
  const result = normalizeProviderGroups({
    groups: [
      { id: 'grp-sub', name: '  订阅组  ', color: 'emerald' },
      { id: 'grp-bad color', name: 'x', color: 'blue' },
      { id: 'grp-dup-id', name: '另一组', color: 'neon' },
      { id: 'grp-dup-id', name: '重复标识', color: 'rose' },
      { id: 'grp-case', name: '订阅组', color: 'blue' },
    ],
    assignments: {
      claude: 'grp-sub',
      gemini: 'grp-missing',
      kiro: '',
      '  ': 'grp-sub',
    },
  })
  assert.equal(result.groups.length, 2)
  assert.deepEqual(result.groups[0], { id: 'grp-sub', name: '订阅组', color: 'emerald' })
  assert.deepEqual(result.groups[1], { id: 'grp-dup-id', name: '另一组', color: 'blue' })
  assert.deepEqual(result.assignments, { claude: 'grp-sub' })
})

test('accounts_groups_add_rename_delete_validation', () => {
  let settings = { groups: [], assignments: {} }
  const empty = addProviderGroup(settings, { name: '   ', color: 'blue' })
  assert.equal(empty.ok, false)
  assert.equal(empty.reason, 'empty')

  const added = addProviderGroup(settings, { id: 'g1', name: ' 订阅组 ', color: 'rose' })
  assert.equal(added.ok, true)
  settings = added.settings
  assert.deepEqual(settings.groups, [{ id: 'g1', name: '订阅组', color: 'rose' }])

  const dup = addProviderGroup(settings, { id: 'g2', name: '订阅组', color: 'blue' })
  assert.equal(dup.ok, false)
  assert.equal(dup.reason, 'duplicate')

  const long = addProviderGroup(settings, { id: 'g3', name: '长'.repeat(49), color: 'blue' })
  assert.equal(long.ok, false)
  assert.equal(long.reason, 'too_long')

  const badColor = addProviderGroup(settings, { id: 'g2', name: '备用组', color: 'neon' })
  assert.equal(badColor.ok, true)
  settings = badColor.settings
  assert.equal(settings.groups[1].color, 'blue')

  const renamed = renameProviderGroup(settings, 'g2', '新名字')
  assert.equal(renamed.ok, true)
  assert.equal(renamed.settings.groups[1].name, '新名字')
  const renameDup = renameProviderGroup(settings, 'g2', '订阅组')
  assert.equal(renameDup.ok, false)
  assert.equal(renameDup.reason, 'duplicate')

  settings = assignProviderToGroup(settings, 'claude', 'g1')
  settings = assignProviderToGroup(settings, 'gemini', 'g2')
  assert.equal(providerGroupOf(settings, 'claude'), 'g1')
  assert.equal(providerGroupMeta(settings, 'gemini')?.name, '备用组')

  const afterDelete = deleteProviderGroup(settings, 'g1')
  assert.equal(afterDelete.groups.length, 1)
  assert.equal(providerGroupOf(afterDelete, 'claude'), '')
  assert.equal(providerGroupOf(afterDelete, 'gemini'), 'g2')

  const assignedUnknown = assignProviderToGroup(settings, 'kimi', 'missing')
  assert.equal(providerGroupOf(assignedUnknown, 'kimi'), '')
})

test('accounts_groups_save_payload_and_filter', () => {
  const settings = {
    groups: [{ id: 'g1', name: ' 订阅组 ', color: 'emerald' }, { id: 'g2', name: '免费组', color: 'bad' }],
    assignments: { claude: 'g1', gemini: 'g-deleted', kiro: 'g2' },
  }
  assert.deepEqual(buildProviderGroupsSavePayload(settings), {
    groups: [
      { id: 'g1', name: '订阅组', color: 'emerald' },
      { id: 'g2', name: '免费组', color: 'blue' },
    ],
    assignments: { claude: 'g1', kiro: 'g2' },
  })
  assert.equal(normalizeGroupFilter('g1', settings), 'g1')
  assert.equal(normalizeGroupFilter('g-deleted', settings), ALL_GROUP_FILTER)
  assert.equal(normalizeGroupFilter(UNGROUPED_FILTER, settings), UNGROUPED_FILTER)
  assert.equal(normalizeGroupFilter(UNGROUPED_FILTER, { groups: [], assignments: {} }), ALL_GROUP_FILTER)

  assert.equal(providerMatchesGroup(settings, 'claude', 'g1'), true)
  assert.equal(providerMatchesGroup(settings, 'gemini', UNGROUPED_FILTER), true)
  assert.equal(providerMatchesGroup(settings, 'claude', UNGROUPED_FILTER), false)
  assert.equal(providerMatchesGroup(settings, 'claude', ALL_GROUP_FILTER), true)

  const counts = groupProviderCounts(settings, ['claude', 'gemini', 'kiro', 'other'])
  assert.equal(counts[ALL_GROUP_FILTER], 4)
  assert.equal(counts.g1, 1)
  assert.equal(counts.g2, 1)
  assert.equal(counts[UNGROUPED_FILTER], 2)
  assert.equal(providerGroupColorHex('rose'), '#f43f5e')
  assert.equal(providerGroupColorHex(undefined), '#2563eb')
})

test('accounts_groups_provider_order_and_reorder_queue', () => {
  assert.deepEqual(orderProviders(['a', 'b', 'c', 'd'], { providerOrder: ['c', 'a'] }), ['c', 'a', 'b', 'd'])
  assert.deepEqual(orderProviders(['a', 'a', '', 'b'], null), ['a', 'b'])

  const accounts = [
    { id: 'b2', provider: 'b', priority: 5 },
    { id: 'a2', provider: 'a', priority: 2 },
    { id: 'a1', provider: 'a', priority: 1 },
    { id: 'c1', provider: 'c', priority: 0 },
    { id: 'b1', provider: 'b', priority: 3 },
  ]
  const queue = buildReorderQueue(['b', 'a'], accounts)
  // b 组按 priority 升序：b1, b2；a 组：a1, a2；未列入的 c 补在末尾
  assert.deepEqual(queue, ['b1', 'b2', 'a1', 'a2', 'c1'])
  const sorted = [...accounts].map(a => a.id).sort()
  assert.deepEqual([...queue].sort(), sorted)
})

test('accounts_groups_sort_rules_default_effective_mutations', () => {
  assert.deepEqual(defaultGroupSortRules('claude', null), [
    { key: 'credit', on: false, dir: 'soon' },
    { key: 'balance', on: false, dir: 'high' },
    { key: 'added', on: false, dir: 'new' },
  ])
  const sorting = {
    configured: { claude: [{ key: 'balance', on: true, dir: 'low' }] },
    rules: { claude: [{ key: 'credit', on: true, dir: 'late' }] },
    creditSortStates: { claude: 'ready', workbuddy: 'unsupported' },
    balanceSortStates: { claude: 'ready', workbuddy: 'unsupported' },
  }
  const effective = effectiveGroupSortRules('claude', sorting)
  assert.deepEqual(effective, [
    { key: 'balance', on: true, dir: 'low' },
    { key: 'credit', on: false, dir: 'soon' },
    { key: 'added', on: false, dir: 'new' },
  ])
  assert.equal(hasCustomGroupSort('claude', sorting), true)
  assert.equal(hasCustomGroupSort('workbuddy', sorting), false)
  assert.deepEqual(effectiveGroupSortRules('workbuddy', sorting), [
    { key: 'credit', on: false, dir: 'soon' },
    { key: 'balance', on: false, dir: 'high' },
    { key: 'added', on: false, dir: 'new' },
  ])
  assert.equal(defaultGroupSortRules('claude', sorting)[0].on, true)

  assert.equal(isSortRuleSupported('claude', { key: 'credit', on: true, dir: 'soon' }, sorting), true)
  assert.equal(isSortRuleSupported('workbuddy', { key: 'balance', on: true, dir: 'high' }, sorting), false)
  assert.equal(isSortRuleSupported('workbuddy', { key: 'added', on: true, dir: 'new' }, sorting), true)

  const moved = moveSortRule(effective, 'added', 'up')
  assert.deepEqual(moved.map(r => r.key), ['balance', 'added', 'credit'])
  const patched = patchSortRule(effective, 'credit', { on: true, dir: 'bad' })
  assert.deepEqual(patched[1], { key: 'credit', on: true, dir: 'soon' })
})

test('accounts_groups_group_accounts_for_view_filters_and_orders', () => {
  const accounts = [
    { id: 'w2', provider: 'workbuddy', priority: 4 },
    { id: 'c1', provider: 'claude', priority: 1 },
    { id: 'w1', provider: 'workbuddy', priority: 0 },
    { id: 'g1', provider: 'gemini', priority: 2 },
  ]
  const groups = {
    groups: [{ id: 'g1', name: '订阅组', color: 'emerald' }],
    assignments: { claude: 'g1' },
  }
  const all = groupAccountsForView(accounts, {
    sorting: { providerOrder: ['claude', 'workbuddy'] },
    groups,
    groupFilter: ALL_GROUP_FILTER,
  })
  assert.deepEqual(all.map(section => section.provider), ['claude', 'workbuddy', 'gemini'])
  assert.deepEqual(all[1].accounts.map(a => a.id), ['w1', 'w2'])
  assert.equal(all[0].group?.name, '订阅组')

  const grouped = groupAccountsForView(accounts, { sorting: null, groups, groupFilter: 'g1' })
  assert.deepEqual(grouped.map(section => section.provider), ['claude'])
  const ungrouped = groupAccountsForView(accounts, { sorting: null, groups, groupFilter: UNGROUPED_FILTER })
  assert.deepEqual(ungrouped.map(section => section.provider).sort(), ['gemini', 'workbuddy'])
})

test('accounts_groups_collapse_helpers', () => {
  assert.deepEqual(parseCollapsedProviders(null), [])
  assert.deepEqual(parseCollapsedProviders('bad json'), [])
  assert.deepEqual(parseCollapsedProviders('["claude","claude","",3]'), ['claude'])
  assert.deepEqual(toggleCollapsedProvider(['claude'], 'claude'), [])
  assert.deepEqual(toggleCollapsedProvider([], 'gemini'), ['gemini'])
})
