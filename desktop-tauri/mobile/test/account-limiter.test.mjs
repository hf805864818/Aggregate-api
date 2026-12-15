// 手机端「账号限制器」纯逻辑单测（G-15）。
//
// 跑法：node --test test/account-limiter.test.mjs（或 npm --prefix desktop-tauri/mobile run test:unit）
// 覆盖：字段模型（limiterGroups / limiters 回退 / namespace 读取）、条件求值（与优先于或）、
// 徽标判定（账号已跳过 / N 个模型）、条件文本与读数文本、条件编辑校验（阈值 / 单位 / 窗口 / 时区）、
// 批量限制器 payload 校验与 verbs。

import test from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'

register('./ts-resolve-hook.mjs', import.meta.url)

const {
  LIMITER_BATCH_MODES,
  batchNeedsBalance,
  blankCondition,
  buildBatchLimiterFields,
  conditionText,
  dateInputValue,
  expressionText,
  groupHit,
  groupsOf,
  limiterBadgeOf,
  limiterBatchModeLabel,
  limiterBatchVerb,
  limiterChanges,
  limiterConditionDraftOf,
  limiterHit,
  limiterStatesOf,
  metricLabel,
  metricsFor,
  modelsOf,
  readingText,
  saveLimiterConditionDraft,
  sourceIdentity,
  sourceLabel,
  sourcesOf,
  validateLimiterGroupsForBatch,
  tokenCount,
} = await import('../src/core/account-limiter.ts')

function localTokenGroup(overrides = {}) {
  return {
    enabled: true,
    action: 'skip',
    target: 'models',
    conditions: [{
      join: 'or',
      sourceId: 'local',
      models: [],
      metric: 'tokens',
      comparison: 'gte',
      threshold: 500000,
      window: { reset: 'daily', utcOffsetMinutes: null },
    }],
    ...overrides,
  }
}

test('limiter_groups_of_and_snapshot_readers', () => {
  const groups = [localTokenGroup()]
  assert.deepEqual(groupsOf({ id: 'a', limiterGroups: groups }), groups)

  const fromLegacy = groupsOf({
    id: 'b',
    limiters: [
      { type: 'balance', action: 'skip', threshold: 5, enabled: true },
      { type: 'token', action: 'disable', threshold: 1000, enabled: false, reset: 'daily' },
      { type: 'token', action: 'skip', threshold: 2000, reset: 'fixed', period: 3600 },
    ],
  })
  assert.equal(fromLegacy.length, 3)
  assert.deepEqual(fromLegacy[0], {
    enabled: true,
    action: 'skip',
    target: 'account',
    conditions: [{
      join: 'or', sourceId: '', models: [], threshold: 5,
      metric: 'remaining', comparison: 'lt',
    }],
  })
  assert.equal(fromLegacy[1].enabled, false)
  assert.equal(fromLegacy[1].action, 'disable')
  assert.deepEqual(fromLegacy[1].conditions[0].window, { reset: 'daily', seconds: 0 })
  assert.equal(fromLegacy[1].conditions[0].metric, 'tokens')
  assert.equal(fromLegacy[1].conditions[0].comparison, 'gte')
  assert.deepEqual(fromLegacy[2].conditions[0].window, { reset: 'fixed', seconds: 3600 })

  const snapshot = {
    quotaSources: { a: [{ id: 'account', label: '主额度', unit: '积分', remaining: 12 }] },
    limiterStates: { a: [{ hit: true, account: false, models: ['m1'], conditions: [] }] },
    limiterModels: { workbuddy: [{ id: 'm1', name: 'Model One' }, { id: 'm2' }] },
  }
  assert.deepEqual(sourcesOf({ id: 'a', provider: 'workbuddy' }, snapshot), snapshot.quotaSources.a)
  assert.deepEqual(sourcesOf({ id: 'x', provider: 'workbuddy' }, snapshot), [
    { id: 'account', label: '账号主额度', provider: 'workbuddy' },
    { id: 'local', label: '本地用量保护', provider: 'workbuddy', localOnly: true },
  ])
  assert.deepEqual(modelsOf(snapshot, 'workbuddy'), [
    { value: 'm1', label: 'Model One（m1）' },
    { value: 'm2', label: 'm2' },
  ])
  assert.deepEqual(limiterStatesOf({ id: 'a' }, snapshot), snapshot.limiterStates.a)
  assert.equal(limiterStatesOf({ id: 'missing' }, snapshot), undefined)
  assert.equal(sourceLabel({ id: 'x', label: '套餐 A' }, 'x'), '套餐 A')
  assert.equal(sourceLabel({ id: 'account', label: 'x', unit: '积分' }), '总积分')
  assert.equal(sourceLabel({ id: 'local', label: 'x' }), '本地用量保护')
})

test('limiter_group_hit_precedence_and_limiter_hit', () => {
  const conditions = [
    { join: 'or', sourceId: 'local', models: [], metric: 'tokens', comparison: 'gte', threshold: 1 },
    { join: 'or', sourceId: 'local', models: [], metric: 'tokens', comparison: 'gte', threshold: 1 },
    { join: 'and', sourceId: 'local', models: [], metric: 'tokens', comparison: 'gte', threshold: 1 },
  ]
  // A OR (B AND C)
  assert.equal(groupHit(conditions, [{ hit: true }, { hit: false }, { hit: false }]), true)
  assert.equal(groupHit(conditions, [{ hit: false }, { hit: true }, { hit: false }]), false)
  assert.equal(groupHit(conditions, [{ hit: false }, { hit: true }, { hit: true }]), true)
  assert.equal(groupHit([], []), false)

  const account = { id: 'a', provider: 'workbuddy', enabled: true, limiterGroups: [localTokenGroup()] }
  const states = [{ hit: true, account: false, models: ['m1'], conditions: [] }]
  assert.equal(limiterHit(account, states), true)
  assert.equal(limiterHit(account, [{ ...states[0], hit: false }]), false)
  assert.equal(limiterHit(account, states, 'balance'), false)
  assert.equal(limiterHit(account, states, 'token'), true)
  assert.equal(limiterHit({ ...account, enabled: false }, states), true)
  assert.equal(limiterHit(account, states, undefined, 'disable'), false)
  assert.equal(limiterHit({ ...account, limiterGroups: [localTokenGroup({ enabled: false })] }, states), false)
})

test('limiter_badge_matches_desktop_status', () => {
  const account = {
    id: 'a',
    provider: 'workbuddy',
    enabled: true,
    limiterGroups: [localTokenGroup()],
  }
  const modelHit = {
    limiterStates: { a: [{ hit: true, account: false, models: ['m1', 'm2', 'm1'], conditions: [] }] },
  }
  const badge = limiterBadgeOf(account, modelHit)
  assert.equal(badge.all, false)
  assert.deepEqual(badge.models, ['m1', 'm2'])
  assert.equal(badge.label, '限制器 · 2 个模型')
  assert.equal(badge.title, '仅跳过命中条件的模型，其他模型仍可转发；点击查看限制器')

  const accountHit = {
    limiterStates: { a: [{ hit: true, account: true, models: [], conditions: [] }] },
  }
  const all = limiterBadgeOf(account, accountHit)
  assert.equal(all.all, true)
  assert.equal(all.label, '限制器 · 账号已跳过')
  assert.equal(all.title, '账号级条件组已触发；点击查看限制器')

  // 账号已跳过判断优先于模型列表
  const both = limiterBadgeOf(account, {
    limiterStates: { a: [{ hit: true, account: true, models: ['m1'], conditions: [] }] },
  })
  assert.equal(both.label, '限制器 · 账号已跳过')

  assert.equal(limiterBadgeOf({ ...account, enabled: false }, modelHit), null)
  assert.equal(limiterBadgeOf(account, { limiterStates: { a: [{ hit: false, account: false, models: [], conditions: [] }] } }), null)
  assert.equal(limiterBadgeOf(account, null), null)
  assert.equal(limiterBadgeOf(null, modelHit), null)

  // 旧版 limiters 回退同样能出徽标
  const legacy = { id: 'b', provider: 'workbuddy', enabled: true, limiters: [{ type: 'balance', action: 'skip', threshold: 1, enabled: true }] }
  const legacyBadge = limiterBadgeOf(legacy, {
    limiterStates: { b: [{ hit: true, account: true, models: [], conditions: [] }] },
  })
  assert.equal(legacyBadge.label, '限制器 · 账号已跳过')
})

test('limiter_condition_text_reading_and_expression', () => {
  const condition = {
    join: 'or',
    sourceId: 'local',
    models: ['gpt-4o', 'claude'],
    metric: 'tokens',
    comparison: 'gte',
    threshold: 500000,
    window: { reset: 'daily', utcOffsetMinutes: null },
  }
  assert.equal(
    conditionText(condition),
    `本地用量保护 · gpt-4o、claude · 本地 Token 消耗 ≥ ${tokenCount(500000)} Token`,
  )
  assert.equal(metricLabel('remaining'), '剩余额度')
  assert.equal(metricLabel('remaining_percent'), '剩余比例')
  assert.equal(metricLabel('used'), '已用额度')
  assert.equal(metricLabel('used_percent'), '已用比例')
  assert.equal(metricLabel('tokens'), '本地 Token 消耗')
  assert.equal(metricLabel('requests'), '本地请求次数')

  const accountSource = {
    join: 'or', sourceId: 'account', models: [], metric: 'remaining', comparison: 'lt', threshold: 5,
  }
  assert.equal(conditionText(accountSource), '账号主额度 · 全部模型 · 剩余额度 < 5')

  const snapshot = {
    quotaSources: {
      a: [
        { id: 'account', label: '主额度', unit: '积分', remaining: 12.345 },
        { id: 'plan:1', label: '套餐一', unit: '额度', remaining: 3, channel: 'plan' },
      ],
    },
  }
  assert.equal(
    readingText(
      { known: true, value: 12.345, hit: false, local: false, models: [], modelValues: {}, windowStart: 0, resetsAt: 0, reason: '' },
      { ...accountSource, sourceId: 'account' },
      { id: 'a' },
      snapshot,
    ),
    '12.35 积分',
  )
  assert.equal(
    readingText(
      { known: true, value: 12.345, hit: false, local: false, models: [], modelValues: { 'm1': 1.234, 'm2': 2 }, windowStart: 0, resetsAt: 0, reason: '' },
      { ...accountSource, sourceId: 'account' },
      { id: 'a' },
      snapshot,
    ),
    'm1：1.23 积分 · m2：2 积分',
  )
  assert.equal(
    readingText(
      { known: false, value: null, hit: false, local: false, models: [], modelValues: {}, windowStart: 0, resetsAt: 0, reason: '此额度不属于账号当前使用的通道' },
      accountSource,
    ),
    '此额度不属于账号当前使用的通道',
  )
  assert.equal(
    readingText(
      { known: false, value: null, hit: false, local: false, models: [], modelValues: {}, windowStart: 0, resetsAt: 0, reason: '' },
      accountSource,
    ),
    '暂无读数',
  )

  const expression = expressionText([
    { ...accountSource },
    { ...accountSource, join: 'and', threshold: 3 },
    { ...accountSource, join: 'or', threshold: 2 },
  ])
  assert.equal(expression, '（账号主额度 · 全部模型 · 剩余额度 < 5 与 账号主额度 · 全部模型 · 剩余额度 < 3） 或 账号主额度 · 全部模型 · 剩余额度 < 2')
})

test('limiter_metrics_for_each_source_kind', () => {
  assert.deepEqual(metricsFor(undefined), ['tokens', 'requests'])
  assert.deepEqual(metricsFor({ id: 'local', label: '本地', localOnly: true }), ['tokens', 'requests'])
  assert.deepEqual(metricsFor({ id: 'account', label: '账号' }), ['remaining'])
  assert.deepEqual(
    metricsFor({ id: 'plan', label: '套餐', remaining: 10, used: 2, total: 100, remainingPercent: 10 }),
    ['remaining', 'used', 'remaining_percent', 'used_percent'],
  )
  assert.deepEqual(
    metricsFor({ id: 'plan', label: '套餐', remaining: null, used: null, total: 0, window: { reset: 'daily' } }),
    ['tokens', 'requests'],
  )
  assert.deepEqual(
    metricsFor({ id: 'plan', label: '套餐', unlimited: true, remaining: 10, window: { reset: 'daily' } }),
    ['tokens', 'requests'],
  )
  assert.deepEqual(blankCondition(), {
    join: 'or', sourceId: 'local', models: [], metric: 'tokens', comparison: 'gte',
    threshold: 500000, window: { reset: 'daily', utcOffsetMinutes: null },
  })
  assert.deepEqual(blankCondition('codearts'), {
    join: 'or', sourceId: 'account', models: [], metric: 'remaining', comparison: 'lt', threshold: 1,
  })
})

test('limiter_condition_draft_conversion_and_validation', () => {
  const token = {
    join: 'or', sourceId: 'local', models: [], metric: 'tokens', comparison: 'gte', threshold: 500000,
    window: { reset: 'daily', utcOffsetMinutes: null },
  }
  const draft = limiterConditionDraftOf(token)
  assert.equal(draft.unit, 'wan')
  assert.equal(draft.threshold, '50')
  assert.equal(draft.period, '1')
  assert.equal(draft.anchor, '')
  const saved = saveLimiterConditionDraft(draft)
  assert.equal(saved.condition.threshold, 500000)
  assert.equal(saved.condition.window.reset, 'daily')
  assert.equal(saved.condition.source, null)

  const yi = limiterConditionDraftOf({ ...token, threshold: 200000000 })
  assert.equal(yi.unit, 'yi')
  assert.equal(yi.threshold, '2')
  assert.equal(saveLimiterConditionDraft(yi).condition.threshold, 200000000)

  const unitDraft = limiterConditionDraftOf({ ...token, threshold: 1234 })
  assert.equal(unitDraft.unit, 'unit')
  assert.equal(unitDraft.threshold, '1234')
  assert.equal(saveLimiterConditionDraft({ ...unitDraft, threshold: '0' }).error, '本地消耗上限必须是大于 0 的安全整数')
  assert.equal(saveLimiterConditionDraft({ ...unitDraft, threshold: '' }).error, '限制阈值必须是非负有限数字')
  assert.equal(saveLimiterConditionDraft({ ...unitDraft, threshold: '-1' }).error, '限制阈值必须是非负有限数字')
  assert.equal(saveLimiterConditionDraft({ ...unitDraft, threshold: 'abc' }).error, '限制阈值必须是非负有限数字')
  assert.equal(saveLimiterConditionDraft({ ...unitDraft, threshold: '0.4' }).error, '本地消耗上限必须是大于 0 的安全整数')

  const percent = limiterConditionDraftOf({
    join: 'or', sourceId: 'account', models: [], metric: 'remaining_percent', comparison: 'lte', threshold: 5,
  })
  assert.equal(saveLimiterConditionDraft({ ...percent, threshold: '101' }).error, '百分比阈值必须在 0~100 之间')
  assert.equal(saveLimiterConditionDraft({ ...percent, threshold: '100' }).condition.threshold, 100)

  const requests = limiterConditionDraftOf({
    join: 'or', sourceId: 'local', models: [], metric: 'requests', comparison: 'gte', threshold: 5,
    window: { reset: 'daily' },
  })
  assert.equal(saveLimiterConditionDraft({ ...requests, threshold: '0.5' }).error, '本地消耗上限必须是大于 0 的安全整数')

  const fixed = limiterConditionDraftOf({
    join: 'or', sourceId: 'local', models: [], metric: 'tokens', comparison: 'gte', threshold: 1000,
    window: { reset: 'fixed', seconds: 7200, utcOffsetMinutes: null },
  })
  assert.equal(fixed.period, '2')
  assert.equal(saveLimiterConditionDraft({ ...fixed, threshold: '1000' }).condition.window.seconds, 7200)
  assert.equal(saveLimiterConditionDraft({ ...fixed, threshold: '1000', period: '0.01' }).error, '统计窗口必须是 1 分钟~31 天')
  assert.equal(saveLimiterConditionDraft({ ...fixed, threshold: '1000', period: '800' }).error, '统计窗口必须是 1 分钟~31 天')

  const total = limiterConditionDraftOf({
    join: 'or', sourceId: 'local', models: [], metric: 'tokens', comparison: 'gte', threshold: 1000,
    window: { reset: 'total', startsAt: 1700000000000, endsAt: 1700003600000 },
  })
  assert.equal(saveLimiterConditionDraft({ ...total, threshold: '1000', ends: total.anchor, end: total.anchor }).error, '统计结束时间必须晚于开始时间')
  const fixedAnchor = saveLimiterConditionDraft({
    ...total, threshold: '1000', anchor: '2026-01-01T00:00', end: '2026-01-02T00:00',
  })
  assert.equal(Number.isFinite(fixedAnchor.condition.window.startsAt), true)
  assert.equal(fixedAnchor.condition.window.endsAt > fixedAnchor.condition.window.startsAt, true)

  const source = {
    id: 'plan:1', label: '套餐一', provider: 'workbuddy', channel: 'plan', planId: 'plan:1', planName: '套餐一',
    unit: '积分', remaining: 10, total: 100, used: 90, remainingPercent: 10, resetsAt: 123,
    models: ['m1'], window: { reset: 'daily' },
  }
  assert.deepEqual(sourceIdentity(source), {
    id: 'plan:1', label: '套餐一', provider: 'workbuddy', channel: 'plan', planId: 'plan:1', planName: '套餐一',
    unit: '积分', models: ['m1'], window: { reset: 'daily' },
  })
  const planCondition = limiterConditionDraftOf({
    join: 'or', sourceId: 'plan:1', source, models: ['m1'], metric: 'remaining', comparison: 'lt', threshold: 50,
  })
  const savedPlan = saveLimiterConditionDraft(planCondition, source)
  assert.equal(savedPlan.condition.source.id, 'plan:1')
  assert.equal('remaining' in savedPlan.condition.source, false)
  assert.equal(saveLimiterConditionDraft(planCondition, { id: 'account', label: '账号' }).condition.source, null)
  assert.equal(dateInputValue(0), '')
})

test('limiter_changes_detects_only_real_edits', () => {
  const account = { id: 'a', limiterGroups: [localTokenGroup()] }
  const draft = [localTokenGroup()]
  assert.equal(limiterChanges(account, draft), null)
  const changed = [localTokenGroup({ enabled: false })]
  assert.deepEqual(limiterChanges(account, changed), { limiterGroups: changed })
})

test('limiter_batch_validation_and_payload_fields', () => {
  assert.deepEqual(LIMITER_BATCH_MODES, ['append', 'replace', 'enable', 'disable', 'clear'])
  assert.equal(limiterBatchModeLabel('append'), '追加规则（保留原有）')
  assert.equal(limiterBatchVerb('append'), '追加限制规则')
  assert.equal(limiterBatchVerb('replace'), '替换全部规则')

  assert.match(validateLimiterGroupsForBatch([]).error, /请至少添加一条限制规则/)
  const planGroup = localTokenGroup({
    conditions: [{
      join: 'or', sourceId: 'plan:1', models: [], metric: 'remaining', comparison: 'lt', threshold: 5,
    }],
  })
  assert.match(validateLimiterGroupsForBatch([planGroup]).error, /套餐实例不能跨账号复制/)
  const emptyGroup = { enabled: true, action: 'skip', target: 'models', conditions: [] }
  assert.match(validateLimiterGroupsForBatch([emptyGroup]).error, /每个条件组必须有 1~32 条条件/)
  const noWindow = localTokenGroup({
    conditions: [{ join: 'or', sourceId: 'local', models: [], metric: 'tokens', comparison: 'gte', threshold: 10 }],
  })
  assert.match(validateLimiterGroupsForBatch([noWindow]).error, /本地消耗条件必须选择统计周期/)
  const invalidThreshold = localTokenGroup({
    conditions: [{ join: 'or', sourceId: 'account', models: [], metric: 'remaining', comparison: 'lt', threshold: -1 }],
  })
  assert.match(validateLimiterGroupsForBatch([invalidThreshold]).error, /限制阈值必须是非负有限数字/)

  const validGroups = [localTokenGroup()]
  const validated = validateLimiterGroupsForBatch(validGroups)
  assert.deepEqual(validated.value, validGroups)
  assert.notEqual(validated.value[0], validGroups[0])
  assert.equal(batchNeedsBalance(validGroups), false)
  assert.equal(batchNeedsBalance([planGroup]), true)

  const append = buildBatchLimiterFields('append', validGroups)
  assert.deepEqual(append.fields.limiterMode, 'append')
  assert.deepEqual(append.fields.limiterGroups, validGroups)
  assert.match(buildBatchLimiterFields('replace', []).error, /请至少添加一条限制规则/)
  assert.deepEqual(buildBatchLimiterFields('enable', []), { fields: { limiterMode: 'enable' } })
  assert.deepEqual(buildBatchLimiterFields('disable', []), { fields: { limiterMode: 'disable' } })
  assert.deepEqual(buildBatchLimiterFields('clear', []), { fields: { limiterMode: 'clear' } })
  assert.match(buildBatchLimiterFields('bogus', []).error, /该动作不走批量接口/)
})
