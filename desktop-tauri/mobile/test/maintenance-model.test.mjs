// 手机端「自动维护」纯逻辑单测（G-09 / S-77..S-84）。

import test from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'

register('./ts-resolve-hook.mjs', import.meta.url)

const {
  DEFAULT_MAINTENANCE_QUERY,
  MAINTENANCE_TASK_IDS,
  buildMaintenanceQueryString,
  buildMaintenanceTaskPatch,
  buildManualWarmupPayload,
  buildWarmupSaveBody,
  canRetryMaintenance,
  clampOffset,
  countDetailStatuses,
  detailProviderOptions,
  filterDetailItems,
  formatDurationSeconds,
  hasMaintenanceFailures,
  hasRunningMaintenance,
  isMaintenanceTaskFailed,
  maintenanceDraftFromTask,
  maintenanceTaskChanged,
  manualTargetsForAccounts,
  normalizeWarmupConfig,
  pageCountOfTotal,
  pageOfOffset,
  paginateItems,
  summarizeWarmup,
  validateMaintenanceDrafts,
  validateManualWarmupDraft,
  validateWarmupConfig,
} = await import('../src/core/maintenance-model.ts')

function task(id, overrides = {}) {
  return {
    id,
    enabled: true,
    interval: 60,
    min: 5,
    max: 1440,
    running: false,
    lastRunAt: null,
    lastResult: null,
    lastError: null,
    nextRunAt: null,
    retryAt: null,
    ...overrides,
  }
}

function item(id, provider, status, overrides = {}) {
  return {
    id,
    provider,
    providerLabel: provider.toUpperCase(),
    accountId: null,
    accountName: null,
    status,
    message: null,
    count: null,
    refreshedAt: null,
    expiresBefore: null,
    expiresAfter: null,
    credentialChanged: null,
    durationMs: null,
    fixed: null,
    retryAt: null,
    forced: false,
    ...overrides,
  }
}

test('maintenance_task_ids_cover_six_tasks', () => {
  assert.deepEqual([...MAINTENANCE_TASK_IDS], [
    'credentialMaintenance',
    'accountWarmup',
    'modelRefresh',
    'updateCheck',
    'pluginCatalogCheck',
    'magpiePluginCheck',
  ])
})

test('maintenance_query_string_matches_camel_case_server_query', () => {
  assert.equal(
    buildMaintenanceQueryString({ ...DEFAULT_MAINTENANCE_QUERY, taskId: 'modelRefresh', status: 'failed', keyword: ' gpt ', offset: 20, limit: 10 }),
    '?taskId=modelRefresh&status=failed&keyword=gpt&offset=20&limit=10',
  )
  assert.equal(buildMaintenanceQueryString(DEFAULT_MAINTENANCE_QUERY), '?offset=0&limit=10')
})

test('failures_running_and_retry_rules', () => {
  assert.equal(hasMaintenanceFailures({ failed: 0, metadata: null }), false)
  assert.equal(hasMaintenanceFailures({ failed: 1, metadata: null }), true)
  assert.equal(hasMaintenanceFailures({ failed: 0, metadata: { status: 'failed' } }), true)
  assert.equal(canRetryMaintenance({ status: 'running', failed: 2 }), false)
  assert.equal(canRetryMaintenance({ status: 'interrupted', failed: 2 }), false)
  assert.equal(canRetryMaintenance({ status: 'completed', failed: 0 }), false)
  assert.equal(canRetryMaintenance({ status: 'partial', failed: 2 }), true)
  const overview = { tasks: [task('modelRefresh', { running: true })], records: { items: [], total: 0, offset: 0, limit: 10 } }
  assert.equal(hasRunningMaintenance(overview), true)
  assert.equal(hasRunningMaintenance({ ...overview, tasks: [task('modelRefresh')] }, { status: 'running' }), true)
  assert.equal(hasRunningMaintenance({ ...overview, tasks: [task('modelRefresh')] }), false)
  assert.equal(isMaintenanceTaskFailed(task('modelRefresh', { running: true }), { status: 'failed' }), false)
  assert.equal(isMaintenanceTaskFailed(task('modelRefresh'), { status: 'partial' }), true)
  assert.equal(isMaintenanceTaskFailed(task('modelRefresh'), { status: 'completed', failed: 0 }), false)
  assert.equal(isMaintenanceTaskFailed(task('modelRefresh'), { status: 'failed' }, 'modelRefresh'), false)
})

test('detail_filter_counts_providers_and_pagination', () => {
  const items = [
    item('i1', 'alpha', 'refreshed'),
    item('i2', 'alpha', 'failed'),
    item('i3', 'beta', 'skipped'),
    item('i4', 'beta', 'failed'),
  ]
  assert.deepEqual(countDetailStatuses(items), { all: 4, failed: 2, refreshed: 1, skipped: 1 })
  assert.deepEqual(filterDetailItems(items, 'failed', '').map(x => x.id), ['i2', 'i4'])
  assert.deepEqual(filterDetailItems(items, 'all', 'alpha').map(x => x.id), ['i1', 'i2'])
  assert.deepEqual(filterDetailItems(items, 'refreshed', 'beta'), [])
  assert.deepEqual(detailProviderOptions(items), [
    { value: 'alpha', label: 'ALPHA' },
    { value: 'beta', label: 'BETA' },
  ])
  const many = Array.from({ length: 23 }, (_, idx) => ({ idx }))
  const page2 = paginateItems(many, 2, 10)
  assert.equal(page2.page, 2)
  assert.equal(page2.pageCount, 3)
  assert.equal(page2.items[0].idx, 10)
  assert.equal(paginateItems(many, 99, 10).page, 3)
  assert.equal(paginateItems(many, 0, 10).page, 1)
  assert.equal(pageOfOffset(20, 10), 3)
  assert.equal(pageCountOfTotal(21, 10), 3)
  assert.equal(clampOffset(90, 25, 10), 20)
  assert.equal(clampOffset(0, 0, 10), 0)
  assert.equal(formatDurationSeconds(1234), 1.2)
  assert.equal(formatDurationSeconds(null), null)
})

test('warmup_config_normalize_validate_and_summarize', () => {
  const providers = [
    {
      id: 'alpha',
      label: 'Alpha',
      accounts: [{ id: 'a1', name: 'A1', enabled: true, hasUnstartedWeekly: true, hasUnstarted5h: false }],
      groups: [{ id: 'default', name: 'Default', defaultModel: 'alpha-1', models: ['alpha-1', 'alpha-2'] }],
    },
    {
      id: 'beta',
      label: 'Beta',
      accounts: [{ id: 'b1', name: 'B1', enabled: true, hasUnstartedWeekly: false, hasUnstarted5h: true }],
      groups: [{ id: 'weekly', name: 'Weekly', defaultModel: 'beta-1', models: ['beta-1'] }],
    },
  ]
  const normalized = normalizeWarmupConfig({ enabled: false, providers: { alpha: { enabled: true, targets: { default: 'alpha-2' } } } }, providers)
  assert.equal(normalized.prompt, '你好')
  assert.equal(normalized.scheduleMode, 'weekly')
  assert.equal(normalized.windowTarget, 'weekly')
  assert.equal(normalized.onlyFullWindow, true)
  assert.equal(normalized.weeklyDays[0], 1)
  assert.equal(normalized.providers.alpha.enabled, true)
  assert.deepEqual(normalized.providers.alpha.targets, { default: 'alpha-2' })
  assert.equal(normalized.providers.beta.enabled, false)
  assert.deepEqual(normalized.providers.beta.targets, { weekly: 'beta-1' })
  assert.deepEqual(normalized.providers.beta.accountIds, [])

  assert.equal(validateWarmupConfig(normalized).valid, true)
  const enabledNoProvider = normalizeWarmupConfig({ enabled: true, providers: {} }, providers)
  assert.ok(validateWarmupConfig(enabledNoProvider).errors.includes('providers'))
  const weeklyNoDays = normalizeWarmupConfig({
    enabled: true,
    weeklyDays: [],
    providers: { alpha: { enabled: true, targets: { default: 'alpha-1' } } },
  }, providers)
  assert.ok(validateWarmupConfig(weeklyNoDays).errors.includes('weeklyDays'))
  const badPrompt = normalizeWarmupConfig({ enabled: false, prompt: 'x'.repeat(201) }, providers)
  assert.ok(validateWarmupConfig(badPrompt).errors.includes('prompt'))
  const badHourly = {
    ...normalizeWarmupConfig({ enabled: true, scheduleMode: 'hourly', providers: { alpha: { enabled: true, targets: { default: 'alpha-1' } } } }, providers),
    everyHours: 0,
  }
  assert.ok(validateWarmupConfig(badHourly).errors.includes('everyHours'))
  assert.deepEqual(buildWarmupSaveBody({ ...enabledNoProvider, prompt: '   ' }).config.prompt, '你好')
  const summary = summarizeWarmup(normalized)
  assert.equal(summary.scheduleMode, 'weekly')
  assert.equal(summary.enabled, false)
})

test('manual_warmup_payload_and_targets', () => {
  const draft = {
    accountIds: ['a1', ' a1 ', 'b1', ''],
    targets: { alpha: { default: ' alpha-2 ', weekly: '  ' }, beta: {} },
    prompt: ' hi ',
    onlyFullWindow: true,
    windowTarget: 'either',
  }
  const payload = buildManualWarmupPayload(draft)
  assert.deepEqual(payload, {
    accountIds: ['a1', 'b1'],
    targets: { alpha: { default: 'alpha-2' } },
    onlyFullWindow: true,
    windowTarget: 'either',
    prompt: 'hi',
  })
  assert.equal(validateManualWarmupDraft(draft).valid, true)
  assert.ok(validateManualWarmupDraft({ ...draft, accountIds: [' '] }).errors.includes('accounts'))
  assert.equal(buildManualWarmupPayload({ ...draft, prompt: '' }).prompt, '你好')

  const providers = [
    {
      id: 'alpha',
      label: 'Alpha',
      accounts: [{ id: 'a1', name: 'A1', enabled: true, hasUnstartedWeekly: true, hasUnstarted5h: false }],
      groups: [{ id: 'default', name: 'Default', defaultModel: 'alpha-1', models: ['alpha-1'] }],
    },
    {
      id: 'beta',
      label: 'Beta',
      accounts: [{ id: 'b1', name: 'B1', enabled: false, hasUnstartedWeekly: false, hasUnstarted5h: true }],
      groups: [{ id: 'weekly', name: 'Weekly', defaultModel: 'beta-1', models: ['beta-1'] }],
    },
  ]
  const picked = manualTargetsForAccounts(providers, ['a1', 'b1'], {
    alpha: { enabled: true, accountScope: 'all_enabled', accountIds: [], targets: { default: 'alpha-2' } },
  })
  assert.deepEqual(picked.targets, { alpha: { default: 'alpha-2' } })
  assert.deepEqual(picked.providers.map(p => p.id), ['alpha'])
})

test('maintenance_settings_validation_and_patch_shapes', () => {
  const tasks = [
    task('credentialMaintenance', { enabled: true, interval: 60, min: 5, max: 1440 }),
    task('accountWarmup', { enabled: true, interval: 0, min: 0, max: 0 }),
    task('pluginCatalogCheck', { enabled: true, interval: 360, min: 5, max: 1440, checkMode: 'follow', autoUpdate: true }),
    task('modelRefresh', { enabled: true, interval: 720, min: 5, max: 1440 }),
  ]
  const drafts = Object.fromEntries(tasks.map(t => [t.id, maintenanceDraftFromTask(t)]))
  assert.equal(validateMaintenanceDrafts(tasks, drafts), null)
  assert.deepEqual(maintenanceDraftFromTask(tasks[2]), { enabled: true, interval: '360', checkMode: 'follow', autoUpdate: true })

  const bad = { ...drafts, modelRefresh: { ...drafts.modelRefresh, interval: '3' } }
  assert.deepEqual(validateMaintenanceDrafts(tasks, bad), { taskId: 'modelRefresh', min: 5, max: 1440 })
  const followBadInterval = { ...drafts, pluginCatalogCheck: { ...drafts.pluginCatalogCheck, interval: 'x' } }
  assert.equal(validateMaintenanceDrafts(tasks, followBadInterval), null)
  const nonInteger = { ...drafts, credentialMaintenance: { ...drafts.credentialMaintenance, interval: '30.5' } }
  assert.equal(validateMaintenanceDrafts(tasks, nonInteger)?.taskId, 'credentialMaintenance')

  assert.equal(maintenanceTaskChanged(tasks[1], { ...drafts.accountWarmup, enabled: false }), true)
  assert.equal(maintenanceTaskChanged(tasks[0], { ...drafts.credentialMaintenance, interval: '60' }), false)
  assert.equal(maintenanceTaskChanged(tasks[2], { ...drafts.pluginCatalogCheck, autoUpdate: false }), true)
  assert.equal(maintenanceTaskChanged(tasks[2], { ...drafts.pluginCatalogCheck, enabled: false }), false)

  assert.deepEqual(buildMaintenanceTaskPatch(tasks[1], { ...drafts.accountWarmup, enabled: false }), { enabled: false })
  assert.deepEqual(buildMaintenanceTaskPatch(tasks[2], drafts.pluginCatalogCheck), { checkMode: 'follow', autoUpdate: true })
  assert.deepEqual(
    buildMaintenanceTaskPatch(tasks[2], { enabled: true, interval: '120', checkMode: 'custom', autoUpdate: false }),
    { checkMode: 'custom', enabled: true, interval: 120, autoUpdate: false },
  )
  assert.deepEqual(
    buildMaintenanceTaskPatch(tasks[3], { enabled: false, interval: '45' }),
    { enabled: false, interval: 45 },
  )
})
