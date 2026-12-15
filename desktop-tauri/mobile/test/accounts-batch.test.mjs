// 手机端「账号批量操作」纯逻辑单测（N-02）。
//
// 跑法（Node ≥ 22.6 自带 TS 类型擦除）：
//   npm --prefix desktop-tauri/mobile run test:unit
// 或：
//   node --test test/accounts-batch.test.mjs
//
// 覆盖：动作表与桌面一致、payload 只带当前动作字段、代理/并发/速率/查询设置校验、
// 作用对象与跳过名单、回执完整性校验与汇总、逐账号刷新 Token、预热草稿与 payload。

import test from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'

register('./ts-resolve-hook.mjs', import.meta.url)

const {
  BATCH_ACTIONS,
  BATCH_CONCURRENCY_MAX,
  BATCH_RPM_MAX,
  BATCH_RPM_WAIT_MAX,
  batchAccountLabel,
  buildBatchPayload,
  buildProxyPayload,
  buildUsageQueryPayload,
  buildWarmupPayload,
  formatUsageInterval,
  hasSelectedWarmupTargets,
  initialBatchFormState,
  initialProxyDraft,
  initialUsageDraft,
  initialWarmupDraft,
  normalizeBatchIds,
  parseConcurrencyDraft,
  parseRateLimitDraft,
  refreshAccountTokensBatch,
  resolveBatchTargets,
  resolveWarmupOptions,
  summarizeBatchResult,
  supportsUsageAccount,
  validateBatchResult,
  willDisableAllEnabled,
} = await import('../src/core/accounts-batch.ts')

function account(id, overrides = {}) {
  return { id, provider: 'workbuddy', name: `账号-${id}`, enabled: true, ...overrides }
}

test('accounts_batch_actions_match_desktop', () => {
  assert.deepEqual(
    BATCH_ACTIONS.map(item => item.id),
    ['proxy', 'concurrency', 'rateLimit', 'usageQuery', 'limiters', 'refresh', 'enable', 'disable', 'warmup', 'remove'],
  )
  const remove = BATCH_ACTIONS.find(item => item.id === 'remove')
  assert.equal(remove.danger, true)
  // G-15 已接入限制器数据模型：批量动作可用，不再标注暂缺
  const limiters = BATCH_ACTIONS.find(item => item.id === 'limiters')
  assert.equal(Boolean(limiters.unavailable), false)
  assert.equal(limiters.label, '限制器')
})

test('accounts_batch_payload_only_carries_action_fields', () => {
  const form = initialBatchFormState()
  form.action = 'remove'
  const built = buildBatchPayload(['a', 'b', 'a', ''], form)
  assert.deepEqual(built.payload, { action: 'remove', ids: ['a', 'b'] })
  assert.equal('proxy' in built.payload, false)
  assert.equal('maxConcurrent' in built.payload, false)
  assert.equal('usageQuery' in built.payload, false)

  form.action = 'enable'
  assert.deepEqual(buildBatchPayload(['a'], form).payload, { action: 'enable', ids: ['a'] })
  form.action = 'disable'
  assert.deepEqual(buildBatchPayload(['a'], form).payload, { action: 'disable', ids: ['a'] })
})

test('accounts_batch_proxy_payload', () => {
  assert.deepEqual(buildProxyPayload({ ...initialProxyDraft(), mode: 'system' }), { value: null })
  assert.deepEqual(buildProxyPayload({ ...initialProxyDraft(), mode: 'direct' }), {
    value: { source: 'direct' },
  })
  assert.deepEqual(
    buildProxyPayload({ ...initialProxyDraft(), mode: 'pool', proxyId: 'pool-1' }),
    { value: { source: 'pool', proxyId: 'pool-1' } },
  )
  assert.match(buildProxyPayload({ ...initialProxyDraft(), mode: 'pool' }).error, /请先选择已保存的代理/)

  const custom = buildProxyPayload({
    mode: 'custom',
    proxyId: '',
    protocol: 'socks5',
    host: ' 10.0.0.1 ',
    port: '1080',
    username: ' u ',
    password: 'p',
  })
  assert.deepEqual(custom.value, {
    source: 'custom',
    protocol: 'socks5',
    host: '10.0.0.1',
    port: 1080,
    username: 'u',
    password: 'p',
    nonDirect: false,
  })
  assert.match(
    buildProxyPayload({ ...initialProxyDraft(), mode: 'custom', host: '', port: '80' }).error,
    /请填写代理主机地址/,
  )
  assert.match(
    buildProxyPayload({ ...initialProxyDraft(), mode: 'custom', host: 'h', port: '0' }).error,
    /代理端口必须是 1-65535 的整数/,
  )
  assert.match(
    buildProxyPayload({ ...initialProxyDraft(), mode: 'custom', host: 'h', port: '65536' }).error,
    /代理端口必须是 1-65535 的整数/,
  )
})

test('accounts_batch_concurrency_and_rate_limit_validation', () => {
  assert.deepEqual(parseConcurrencyDraft('12'), { value: 12 })
  assert.deepEqual(parseConcurrencyDraft('0'), { value: 0 })
  assert.deepEqual(parseConcurrencyDraft('9999'), { value: BATCH_CONCURRENCY_MAX })
  assert.deepEqual(parseConcurrencyDraft('3.6'), { value: 4 })
  assert.match(parseConcurrencyDraft('').error, /并发上限必须是 0~999 的整数/)
  assert.match(parseConcurrencyDraft('-1').error, /并发上限必须是 0~999 的整数/)
  assert.match(parseConcurrencyDraft('abc').error, /并发上限必须是 0~999 的整数/)

  assert.deepEqual(parseRateLimitDraft('60', '30'), { value: { maxRpm: 60, rpmWaitSeconds: 30 } })
  assert.deepEqual(parseRateLimitDraft('60', ''), { value: { maxRpm: 60, rpmWaitSeconds: 0 } })
  // 0 = 不限：桌面不发送 rpmWaitSeconds
  assert.deepEqual(parseRateLimitDraft('0', '99'), { value: { maxRpm: 0 } })
  assert.match(parseRateLimitDraft('1.5', '0').error, /请求速率上限必须是 0~100000 的整数/)
  assert.match(parseRateLimitDraft('100001', '0').error, /请求速率上限必须是 0~100000 的整数/)
  assert.match(parseRateLimitDraft('-1', '0').error, /请求速率上限必须是 0~100000 的整数/)
  assert.match(parseRateLimitDraft('10', String(BATCH_RPM_WAIT_MAX + 1)).error, /超速最长等待必须是 0~300 的整数秒/)
  assert.match(parseRateLimitDraft('10', '-1').error, /超速最长等待必须是 0~300 的整数秒/)

  const form = initialBatchFormState()
  form.action = 'rateLimit'
  form.rpmInput = '0'
  form.rpmWaitInput = '60'
  const zero = buildBatchPayload(['a'], form)
  assert.deepEqual(zero.payload, { action: 'rateLimit', ids: ['a'], maxRpm: 0 })
  form.rpmInput = '120'
  const limited = buildBatchPayload(['a'], form)
  assert.deepEqual(limited.payload, { action: 'rateLimit', ids: ['a'], maxRpm: 120, rpmWaitSeconds: 60 })

  form.action = 'concurrency'
  form.concInput = '5'
  assert.deepEqual(buildBatchPayload(['a'], form).payload, {
    action: 'concurrency',
    ids: ['a'],
    maxConcurrent: 5,
  })
})

test('accounts_batch_usage_query_draft', () => {
  const defaults = initialUsageDraft()
  // 混选默认不预填间隔：未填不能直接执行（与桌面 accounts-batch-dialog 的初始草稿一致）
  assert.equal(defaults.intervalInput, '')
  assert.match(buildUsageQueryPayload(defaults).error, /请填写查询间隔/)
  assert.deepEqual(buildUsageQueryPayload({ ...defaults, intervalInput: '10' }).value, {
    enabled: true,
    interval: 600,
    retries: 3,
    timeoutSeconds: 60,
    scheduleMode: 'global',
  })

  assert.deepEqual(
    buildUsageQueryPayload({ ...defaults, intervalInput: '2', unit: 'hours', scheduleMode: 'fixed' }).value,
    { enabled: true, interval: 7200, retries: 3, timeoutSeconds: 60, scheduleMode: 'fixed' },
  )
  assert.deepEqual(
    buildUsageQueryPayload({ ...defaults, intervalInput: '45', unit: 'seconds' }).value.interval,
    45,
  )
  assert.deepEqual(
    buildUsageQueryPayload({ ...defaults, enabled: false, intervalInput: 'abc' }).value,
    { enabled: false, interval: 0, retries: 3, timeoutSeconds: 60, scheduleMode: 'global' },
  )
  assert.match(buildUsageQueryPayload({ ...defaults, intervalInput: '' }).error, /请填写查询间隔/)
  assert.match(buildUsageQueryPayload({ ...defaults, intervalInput: '29', unit: 'seconds' }).error, /查询间隔必须是 30 秒 ~ 24 小时/)
  assert.match(buildUsageQueryPayload({ ...defaults, retriesInput: '11' }).error, /失败重试次数必须是 0~10 的整数/)
  assert.match(buildUsageQueryPayload({ ...defaults, timeoutInput: '14' }).error, /整轮查询时限必须是 15~180 秒的整数/)
  assert.match(buildUsageQueryPayload({ ...defaults, timeoutInput: '181' }).error, /整轮查询时限必须是 15~180 秒的整数/)

  const form = initialBatchFormState()
  form.action = 'usageQuery'
  form.usage = { ...form.usage, intervalInput: '10' }
  const payload = buildBatchPayload(['a', 'b'], form)
  assert.deepEqual(payload.payload, {
    action: 'usageQuery',
    ids: ['a', 'b'],
    usageQuery: { enabled: true, interval: 600, retries: 3, timeoutSeconds: 60, scheduleMode: 'global' },
  })
  assert.equal(formatUsageInterval(600), '10 分钟')
  assert.equal(formatUsageInterval(7200), '2 小时')
  assert.equal(formatUsageInterval(45), '45 秒')
})

test('accounts_batch_non_batch_actions_are_rejected_by_batch_builder', () => {
  const form = initialBatchFormState()
  for (const action of ['refresh', 'warmup']) {
    form.action = action
    const built = buildBatchPayload(['a'], form)
    assert.match(built.error, /该动作不走批量接口/)
  }
})

test('accounts_batch_limiters_payload_and_targets', () => {
  const localGroup = {
    enabled: true,
    action: 'skip',
    target: 'models',
    conditions: [{
      join: 'or', sourceId: 'local', models: [], metric: 'tokens', comparison: 'gte',
      threshold: 500000, window: { reset: 'daily', utcOffsetMinutes: null },
    }],
  }
  const balanceGroup = {
    enabled: true,
    action: 'skip',
    target: 'account',
    conditions: [{ join: 'or', sourceId: 'account', models: [], metric: 'remaining', comparison: 'lt', threshold: 5 }],
  }
  const form = initialBatchFormState()
  form.action = 'limiters'

  // append / replace 需要 limiterGroups
  form.limiterMode = 'append'
  form.limiterGroups = [localGroup]
  assert.deepEqual(buildBatchPayload(['a', 'b', 'a'], form).payload, {
    action: 'limiters',
    ids: ['a', 'b'],
    limiterMode: 'append',
    limiterGroups: [localGroup],
  })
  form.limiterMode = 'replace'
  assert.deepEqual(buildBatchPayload(['a'], form).payload, {
    action: 'limiters',
    ids: ['a'],
    limiterMode: 'replace',
    limiterGroups: [localGroup],
  })
  form.limiterGroups = []
  assert.match(buildBatchPayload(['a'], form).error, /请至少添加一条限制规则；清空请使用清空操作/)

  // enable / disable / clear 只带 limiterMode，不带 limiterGroups
  for (const mode of ['enable', 'disable', 'clear']) {
    form.limiterMode = mode
    form.limiterGroups = []
    assert.deepEqual(buildBatchPayload(['a', 'b'], form).payload, {
      action: 'limiters',
      ids: ['a', 'b'],
      limiterMode: mode,
    })
  }

  // 目标集合：仅本地 Token 条件时全部选中账号生效；带余额条件时跳过不支持余额查询的账号
  const accounts = [
    account('wb'),
    account('cmd', { provider: 'commandcode' }),
    account('manual', { provider: 'custom-1' }),
  ]
  const allTargets = resolveBatchTargets('limiters', accounts, {}, { mode: 'append', groups: [localGroup] })
  assert.deepEqual(allTargets.targets.map(item => item.id), ['wb', 'cmd', 'manual'])
  assert.equal(allTargets.skipped.length, 0)
  const balanceTargets = resolveBatchTargets('limiters', accounts, {}, { mode: 'replace', groups: [balanceGroup] })
  assert.deepEqual(balanceTargets.targets.map(item => item.id), ['wb'])
  assert.deepEqual(balanceTargets.skipped.map(item => item.account.id), ['cmd', 'manual'])
  assert.match(balanceTargets.skipped[0].reason, /该提供商不支持余额查询/)
  // 不开规则编辑的模式不按余额查询能力过滤
  const clearTargets = resolveBatchTargets('limiters', accounts, {}, { mode: 'clear', groups: [] })
  assert.equal(clearTargets.targets.length, 3)
  assert.equal(clearTargets.skipped.length, 0)
})

test('accounts_batch_targets_and_skips', () => {
  const accounts = [
    account('wb'),
    account('guest', { provider: 'workbuddy', isGuest: true }),
    account('cmd', { provider: 'commandcode' }),
    account('manual', { provider: 'custom-1' }),
    account('manual-q', { provider: 'custom-1', balanceQuery: { scheme: 'api' } }),
    account('plugin-default', { provider: 'my-plugin-unknown' }),
    account('plugin-usage', { provider: 'my-plugin' }),
    account('disabled', { enabled: false }),
  ]
  // 插件申报优先于内置兜底表
  const declared = { 'my-plugin': { usage: true }, commandcode: { usage: true } }
  assert.equal(supportsUsageAccount(accounts[0], declared), true)
  assert.equal(supportsUsageAccount(accounts[1], declared), false)
  assert.equal(supportsUsageAccount(accounts[2], {}), false)
  assert.equal(supportsUsageAccount(accounts[2], declared), true)
  assert.equal(supportsUsageAccount(accounts[3], declared), false)
  assert.equal(supportsUsageAccount(accounts[4], declared), true)
  assert.equal(supportsUsageAccount(accounts[5], declared), false)
  assert.equal(supportsUsageAccount(accounts[6], declared), true)

  const usage = resolveBatchTargets('usageQuery', accounts, declared)
  assert.deepEqual(
    usage.targets.map(item => item.id),
    ['wb', 'cmd', 'manual-q', 'plugin-usage', 'disabled'],
  )
  assert.deepEqual(
    usage.skipped.map(item => item.account.id),
    ['guest', 'manual', 'plugin-default'],
  )
  assert.match(usage.skipped[0].reason, /该提供商不支持余额查询/)

  const warmup = resolveBatchTargets('warmup', accounts, declared)
  assert.equal(warmup.targets.length, accounts.length - 1)
  assert.deepEqual(warmup.skipped.map(item => item.account.id), ['disabled'])
  assert.match(warmup.skipped[0].reason, /已禁用跳过/)

  const remove = resolveBatchTargets('remove', accounts, declared)
  assert.equal(remove.targets.length, accounts.length)
  assert.equal(remove.skipped.length, 0)
})

test('accounts_batch_will_disable_all_enabled', () => {
  const accounts = [account('a'), account('b'), account('c', { enabled: false })]
  assert.equal(willDisableAllEnabled(accounts, ['a'], 'disable'), false)
  assert.equal(willDisableAllEnabled(accounts, ['a', 'b'], 'disable'), true)
  assert.equal(willDisableAllEnabled(accounts, ['a', 'b'], 'remove'), true)
  assert.equal(willDisableAllEnabled(accounts, ['a', 'b'], 'enable'), false)
  assert.equal(willDisableAllEnabled([account('a', { enabled: false })], ['a'], 'disable'), false)
})

test('accounts_batch_result_validation_and_summary', () => {
  const payload = { action: 'concurrency', ids: ['a', 'b', 'c'] }
  const valid = {
    ok: [
      { id: 'a', name: 'A', changes: ['并发上限 → 3'] },
      { id: 'b', name: 'B', changes: [] },
    ],
    skipped: [{ id: 'c', name: 'C', reason: '无权限' }],
    failed: [],
    list: { accounts: [] },
  }
  assert.equal(validateBatchResult(valid, payload), valid)
  assert.throws(() => validateBatchResult(null, payload), /批量操作未返回结果/)
  assert.throws(
    () => validateBatchResult({ ...valid, ok: valid.ok.slice(0, 1), skipped: [] }, payload),
    /批量操作结果不完整/,
  )
  assert.throws(
    () => validateBatchResult({ ...valid, ok: [...valid.ok, { id: 'a' }] }, payload),
    /批量操作结果不完整/,
  )
  assert.throws(
    () => validateBatchResult({ ...valid, ok: [...valid.ok, { id: 'zzz' }] }, payload),
    /批量操作结果不完整/,
  )
  assert.throws(
    () => validateBatchResult({ ...valid, list: undefined }, payload),
    /批量操作结果不完整/,
  )

  const summary = summarizeBatchResult('concurrency', valid)
  assert.deepEqual(
    { ok: summary.ok, unchanged: summary.unchanged, skipped: summary.skipped.length, failed: summary.failed.length },
    { ok: 1, unchanged: 1, skipped: 1, failed: 0 },
  )

  const removePayload = { action: 'remove', ids: ['a', 'b'] }
  assert.equal(
    validateBatchResult({ removed: [{ id: 'a' }], failed: [{ id: 'b', error: '账号不存在' }], list: { accounts: [] } }, removePayload).removed.length,
    1,
  )
  const removed = summarizeBatchResult('remove', {
    removed: [{ id: 'a' }, { id: 'b' }],
    failed: [],
    skipped: [],
    list: { accounts: [] },
  })
  assert.deepEqual({ ok: removed.ok, unchanged: removed.unchanged, fail: removed.failed.length }, {
    ok: 2,
    unchanged: 0,
    fail: 0,
  })

  const refreshed = summarizeBatchResult('refresh', {
    ok: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }],
    failed: [{ id: 'c', error: 'x' }],
    skipped: [],
  })
  assert.deepEqual({ ok: refreshed.ok, unchanged: refreshed.unchanged, fail: refreshed.failed.length }, {
    ok: 2,
    unchanged: 0,
    fail: 1,
  })
})

test('accounts_batch_refresh_tokens_sequentially', async () => {
  const accounts = [
    account('a', { provider: 'workbuddy' }),
    account('b', { provider: 'zcode' }),
    account('c'),
  ]
  const calls = []
  const progress = []
  const responses = {
    a: { refreshedId: 'a', list: { accounts: [account('a')] } },
    // provider 变了：必须判定未确认
    b: { refreshedId: 'b', list: { accounts: [account('b', { provider: 'workbuddy' })] } },
    // needsRelogin：必须判定失败
    c: { refreshedId: 'c', list: { accounts: [account('c', { needsRelogin: true })] } },
  }
  const result = await refreshAccountTokensBatch(
    ['a', 'b', 'c'],
    accounts,
    async id => {
      calls.push(id)
      return responses[id]
    },
    item => progress.push(item),
  )
  assert.deepEqual(calls, ['a', 'b', 'c'])
  assert.deepEqual(result.ok.map(item => item.id), ['a'])
  assert.deepEqual(result.failed.map(item => item.id), ['b', 'c'])
  assert.match(result.failed[0].error, /Token 刷新结果未确认/)
  assert.deepEqual(result.skipped, [])
  assert.equal(progress[0].completed, 0)
  assert.equal(progress[progress.length - 1].completed, 3)
  assert.equal(progress[progress.length - 1].total, 3)

  const missing = await refreshAccountTokensBatch(['ghost'], accounts, async () => ({}))
  assert.match(missing.failed[0].error, /账号不存在/)
})

test('accounts_batch_warmup_helpers', () => {
  const payload = {
    config: {
      enabled: true,
      windowTarget: '5h',
      scheduleMode: 'weekly',
      weeklyDays: [1],
      runTime: '03:00',
      everyDays: 1,
      everyHours: 1,
      cooldownHours: 1,
      onlyFullWindow: false,
      prompt: 'hello',
      providers: {
        workbuddy: { enabled: true, accountScope: 'all_enabled', accountIds: [], targets: { g1: 'saved-model' } },
      },
    },
    providers: [
      {
        id: 'workbuddy',
        label: 'WorkBuddy',
        accounts: [
          { id: 'a', name: 'A', enabled: true, hasUnstartedWeekly: true, hasUnstarted5h: true },
          { id: 'x', name: 'X', enabled: true, hasUnstartedWeekly: true, hasUnstarted5h: true },
          { id: 'off', name: 'OFF', enabled: false, hasUnstartedWeekly: true, hasUnstarted5h: true },
        ],
        groups: [
          { id: 'g1', name: '周额度', defaultModel: 'default-model', models: ['saved-model', 'default-model'] },
          { id: 'g2', name: '5h', defaultModel: 'm2', models: ['m2', 'm3'] },
        ],
      },
      {
        id: 'other',
        label: 'Other',
        accounts: [{ id: 'z', name: 'Z', enabled: true, hasUnstartedWeekly: true, hasUnstarted5h: true }],
        groups: [{ id: 'g9', name: 'G9', defaultModel: 'm9', models: ['m9'] }],
      },
    ],
  }
  const resolved = resolveWarmupOptions(payload, ['a', 'off'])
  assert.deepEqual(resolved.providers.map(item => item.id), ['workbuddy'])
  assert.deepEqual(resolved.providers[0].accounts.map(item => item.id), ['a'])
  assert.deepEqual(resolved.draft.targets, {
    workbuddy: { g1: 'saved-model', g2: 'm2' },
  })
  assert.equal(resolved.draft.onlyFullWindow, false)
  assert.equal(resolved.draft.windowTarget, '5h')
  assert.equal(resolved.draft.prompt, 'hello')

  assert.equal(hasSelectedWarmupTargets(resolved.draft), true)
  assert.equal(hasSelectedWarmupTargets({ targets: {} }), false)
  assert.equal(hasSelectedWarmupTargets({ targets: { workbuddy: { g1: '  ' } } }), false)

  const built = buildWarmupPayload(['a', 'a', 'b'], {
    ...initialWarmupDraft(),
    targets: { workbuddy: { g1: 'm1' } },
    onlyFullWindow: true,
    windowTarget: 'weekly',
    prompt: '   ',
  })
  assert.deepEqual(built, {
    accountIds: ['a', 'b'],
    targets: { workbuddy: { g1: 'm1' } },
    onlyFullWindow: true,
    windowTarget: 'weekly',
    prompt: '你好',
  })
})

test('accounts_batch_normalize_ids_and_labels', () => {
  assert.deepEqual(normalizeBatchIds(['a', '', 'a', 'b']), ['a', 'b'])
  assert.equal(batchAccountLabel({ id: 'id1', name: ' 名称 ' }), '名称')
  assert.equal(batchAccountLabel({ id: 'id1', email: 'a@b.c' }), 'a@b.c')
  assert.equal(batchAccountLabel({ id: 'id1' }), 'id1')
})
