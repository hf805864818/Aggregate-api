// 手机端账号设置字段 / 添加账号初始设置纯逻辑单测（N-04 / N-08）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'

register('./ts-resolve-hook.mjs', import.meta.url)

const {
  ACCOUNT_RPM_WAIT_DEFAULT,
  accountUserAgentEditable,
  buildAddAccountSettingsPayload,
  buildForwardingPatch,
  codexServiceTierLabel,
  customProviderUserAgentEditable,
  forwardingDraftOf,
  initialAddAccountSettingsDraft,
  makeLimiterGroup,
  normalizeCodexServiceTier,
  normalizeLimiterGroups,
  readUsageChanges,
  readUsageDraft,
  usageDraftIsDefault,
  usageDraftOf,
  usageQueryOf,
} = await import('../src/core/accounts-settings.ts')

test('accounts_settings_codex_tier_and_forwarding_patch', () => {
  assert.equal(normalizeCodexServiceTier('priority'), 'priority')
  assert.equal(normalizeCodexServiceTier(' FAST? '), '')
  assert.equal(normalizeCodexServiceTier('Ultrafast'), 'ultrafast')
  assert.equal(normalizeCodexServiceTier(null), '')
  assert.equal(codexServiceTierLabel('default'), '标准 (Standard)')
  assert.equal(codexServiceTierLabel(''), '跟随默认')

  const account = {
    provider: 'codex-subscription',
    allowRouteSkip: true,
    codexServiceTier: 'default',
    userAgent: 'Old/1.0',
    userAgentOverridable: true,
  }
  assert.deepEqual(forwardingDraftOf(account), {
    allowRouteSkip: true,
    codexServiceTier: 'default',
    userAgent: 'Old/1.0',
  })
  assert.deepEqual(
    buildForwardingPatch(account, { allowRouteSkip: true, codexServiceTier: 'default', userAgent: 'Old/1.0' }, { uaEditable: true }),
    {},
  )
  assert.deepEqual(
    buildForwardingPatch(account, { allowRouteSkip: false, codexServiceTier: 'priority', userAgent: ' New/2.0 ' }, { uaEditable: true }),
    { allowRouteSkip: false, codexServiceTier: 'priority', userAgent: 'New/2.0' },
  )
  assert.deepEqual(
    buildForwardingPatch(account, { allowRouteSkip: true, codexServiceTier: 'ultrafast', userAgent: 'X' }, { uaEditable: false }),
    { codexServiceTier: 'ultrafast' },
  )
  // 非 Codex 账号不提交推理档位；空 UA 表示清除覆盖
  const normal = { provider: 'claude', allowRouteSkip: true, userAgent: 'Old', codexServiceTier: 'priority' }
  assert.deepEqual(
    buildForwardingPatch(normal, { allowRouteSkip: true, codexServiceTier: 'default', userAgent: '' }, { uaEditable: true }),
    { userAgent: '' },
  )
})

test('accounts_settings_user_agent_editability', () => {
  assert.equal(accountUserAgentEditable({ provider: 'claude', userAgentOverridable: true }), true)
  assert.equal(accountUserAgentEditable({ provider: 'claude', userAgentOverridable: false }), false)
  assert.equal(
    accountUserAgentEditable({ provider: 'claude' }, [{ id: 'claude', userAgentOverridable: true }]),
    true,
  )
  assert.equal(accountUserAgentEditable({ provider: 'claude' }, [{ id: 'claude' }]), false)

  assert.equal(customProviderUserAgentEditable(null), true)
  assert.equal(customProviderUserAgentEditable({ userAgentOverridable: false }), false)
  assert.equal(
    customProviderUserAgentEditable({ clientEmulation: 'opencode', baseUrl: 'https://opencode.ai/zen/v1' }),
    false,
  )
  assert.equal(
    customProviderUserAgentEditable({ clientEmulation: 'opencode', baseUrl: 'https://opencode.ai/zen/go/v1' }),
    true,
  )
  assert.equal(
    customProviderUserAgentEditable({
      headers: { 'X-Client-Type': 'cline-sdk', 'User-Agent': 'Cline/3.2' },
    }),
    false,
  )
  assert.equal(customProviderUserAgentEditable({ headers: { 'X-Tenant': '1' } }), true)
})

test('accounts_settings_usage_draft_validation', () => {
  const normalized = usageQueryOf(null)
  assert.deepEqual(normalized, { enabled: true, interval: 600, retries: 3, timeoutSeconds: 60, scheduleMode: 'global' })
  assert.equal(usageQueryOf({ usageQuery: { retries: 99 } }).retries, 3)
  assert.equal(usageQueryOf({ usageQuery: { timeoutSeconds: 5 } }).timeoutSeconds, 60)

  const draft = usageDraftOf(null)
  assert.equal(usageDraftIsDefault(draft), true)
  assert.deepEqual(readUsageDraft(draft).value, normalized)

  const changed = {
    ...draft,
    intervalInput: '30',
    unit: 'seconds',
    retriesInput: '5',
    timeoutInput: '120',
    scheduleMode: 'fixed',
  }
  assert.equal(usageDraftIsDefault(changed), false)
  assert.deepEqual(readUsageDraft(changed).value, {
    enabled: true,
    interval: 30,
    retries: 5,
    timeoutSeconds: 120,
    scheduleMode: 'fixed',
  })

  assert.match(readUsageDraft({ ...draft, retriesInput: '11' }).error, /失败重试次数/)
  assert.match(readUsageDraft({ ...draft, timeoutInput: '10' }).error, /整轮查询时限/)
  assert.match(readUsageDraft({ ...draft, intervalInput: '5', unit: 'seconds' }).error, /查询间隔/)
  assert.match(readUsageDraft({ ...draft, intervalInput: 'abc' }).error, /查询间隔/)

  const disabled = readUsageDraft({ ...draft, enabled: false, intervalInput: '5' })
  assert.equal(disabled.value.enabled, false)
  assert.equal(disabled.value.retries, 3)

  // 无改动返回 null；只改时限返回 patch；关闭时保留原 interval
  assert.equal(readUsageChanges({ usageQuery: normalized }, draft), null)
  const timeoutOnly = readUsageChanges(
    { usageQuery: normalized },
    { ...draft, timeoutInput: '90' },
  )
  assert.deepEqual(timeoutOnly, {
    patch: { usageQuery: { enabled: true, interval: 600, retries: 3, timeoutSeconds: 90, scheduleMode: 'global' } },
  })
  const off = readUsageChanges(
    { usageQuery: { ...normalized, timeoutSeconds: 90 } },
    { ...draft, enabled: false, timeoutInput: '90' },
  )
  assert.deepEqual(off, {
    patch: { usageQuery: { enabled: false, interval: 600, retries: 3, timeoutSeconds: 90, scheduleMode: 'global' } },
  })
  assert.ok(readUsageChanges({ usageQuery: normalized }, { ...draft, timeoutInput: '1' }).error)
})

test('accounts_settings_limiter_groups', () => {
  const built = makeLimiterGroup({ metric: 'remaining_percent', comparison: 'lte', threshold: '10', action: 'disable' })
  assert.deepEqual(built.group, {
    enabled: true,
    action: 'disable',
    target: 'account',
    conditions: [{
      join: 'and',
      sourceId: '',
      models: [],
      metric: 'remaining_percent',
      comparison: 'lte',
      threshold: 10,
    }],
  })
  assert.match(makeLimiterGroup({ threshold: '' }).error, /阈值/)
  assert.match(makeLimiterGroup({ threshold: -1 }).error, /阈值/)
  assert.deepEqual(normalizeLimiterGroups([built.group, { conditions: [] }, { conditions: [{ metric: 'x', comparison: 'lt', threshold: 1 }] }]), [built.group])
})

test('accounts_settings_add_account_initial_payload', () => {
  const initial = initialAddAccountSettingsDraft()
  const built = buildAddAccountSettingsPayload(initial, {
    uaEditable: true,
    supportsUsage: true,
    proxy: null,
  })
  assert.deepEqual(built.payload, {})
  assert.equal(built.payload.proxy, undefined)

  const draft = {
    ...initial,
    enabled: false,
    allowRouteSkip: false,
    maxConcurrentInput: '3',
    maxRpmInput: '60',
    rpmWaitInput: '90',
    userAgent: ' CustomUA/1.0 ',
    usage: { ...initial.usage, enabled: true, intervalInput: '5', unit: 'minutes', retriesInput: '4', timeoutInput: '90' },
    limiterGroups: [makeLimiterGroup({ threshold: 5 }).group],
  }
  const full = buildAddAccountSettingsPayload(draft, {
    uaEditable: true,
    supportsUsage: true,
    proxy: { source: 'direct' },
    balanceQuery: { userId: 'u1' },
  })
  assert.deepEqual(full.payload, {
    enabled: false,
    allowRouteSkip: false,
    maxConcurrent: 3,
    maxRpm: 60,
    rpmWaitSeconds: 90,
    userAgent: 'CustomUA/1.0',
    usageQuery: { enabled: true, interval: 300, retries: 4, timeoutSeconds: 90, scheduleMode: 'global' },
    balanceQuery: { userId: 'u1' },
    limiterGroups: draft.limiterGroups,
  })

  // 只包含用户显式设置的字段
  const minimal = buildAddAccountSettingsPayload(
    { ...initial, enabled: true, allowRouteSkip: true, maxConcurrentInput: '0', maxRpmInput: '0', rpmWaitInput: String(ACCOUNT_RPM_WAIT_DEFAULT) },
    { uaEditable: true, supportsUsage: true, proxy: null },
  )
  assert.deepEqual(minimal.payload, {})

  // UA 不可编辑时忽略；未改代理时不带 proxy；proxyDirty 时空值也显式传 null
  const uaHidden = buildAddAccountSettingsPayload(
    { ...draft, proxyDirty: true },
    { uaEditable: false, supportsUsage: false, proxy: null },
  )
  assert.equal('userAgent' in uaHidden.payload, false)
  assert.equal('usageQuery' in uaHidden.payload, false)
  assert.equal(uaHidden.payload.proxy, null)

  // 校验错误带 pane 供 UI 定位
  const badConc = buildAddAccountSettingsPayload({ ...initial, maxConcurrentInput: '-1' }, { uaEditable: true })
  assert.equal(badConc.pane, 'forwarding')
  assert.match(badConc.error, /并发上限/)
  const badRpm = buildAddAccountSettingsPayload({ ...initial, maxRpmInput: '999999' }, { uaEditable: true })
  assert.equal(badRpm.pane, 'forwarding')
  const badWait = buildAddAccountSettingsPayload({ ...initial, rpmWaitInput: '301' }, { uaEditable: true })
  assert.match(badWait.error, /超速最长等待/)
  const badUsage = buildAddAccountSettingsPayload(
    { ...initial, usage: { ...initial.usage, timeoutInput: '5' } },
    { uaEditable: true, supportsUsage: true },
  )
  assert.equal(badUsage.pane, 'query')
  assert.match(badUsage.error, /整轮查询时限/)
})
