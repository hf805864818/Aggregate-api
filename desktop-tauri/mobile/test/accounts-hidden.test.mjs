// 未显示账号抽屉（N-06）纯逻辑单测。
import test from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'

register('./ts-resolve-hook.mjs', import.meta.url)

const {
  EMPTY_HIDDEN_SUMMARY,
  hiddenBrokenCount,
  hiddenFilterCounts,
  hiddenLoadingCount,
  hiddenNeedsPolling,
  mergeHiddenWithStartup,
  normalizeHiddenSummary,
} = await import('../src/core/accounts-hidden.ts')

function startup(phase, extra = {}) {
  return {
    phase,
    attempt: 1,
    startedAt: 1,
    updatedAt: 10,
    finishedAt: null,
    deadlineAt: null,
    error: null,
    previousError: null,
    ...extra,
  }
}

test('归一化 hiddenAccounts 摘要：丢弃无效项、重算总数', () => {
  assert.deepEqual(normalizeHiddenSummary(undefined), { ...EMPTY_HIDDEN_SUMMARY, byProvider: {}, providers: [] })
  const summary = normalizeHiddenSummary({
    total: 99,
    providers: [
      { id: 'cline-pass', label: 'Cline Pass', count: 2, reason: 'replaced_by_template', templateKey: 'clinepass' },
      { id: 'pluginx', count: 3, reason: 'not_installed' },
      { id: 'bad', count: 0, reason: 'not_installed' },
      { id: '', count: 1, reason: 'loading' },
      { id: 'weird', count: 1, reason: 'unknown_reason' },
    ],
  })
  assert.equal(summary.total, 6)
  assert.deepEqual(summary.byProvider, { 'cline-pass': 2, pluginx: 3, weird: 1 })
  assert.equal(summary.providers.find(item => item.id === 'pluginx').label, 'pluginx')
  assert.equal(summary.providers.find(item => item.id === 'weird').reason, 'not_loaded')
  assert.equal(summary.providers.find(item => item.id === 'cline-pass').templateKey, 'clinepass')
  // 只有 total 没有 providers 时保留声明总数
  assert.equal(normalizeHiddenSummary({ total: 4, providers: [] }).total, 4)
})

test('叠加插件启动态：逐分支重算隐藏原因', () => {
  const summary = normalizeHiddenSummary({
    providers: [
      { id: 'retired', label: 'Retired', count: 2, reason: 'replaced_by_template' },
      { id: 'notinst', count: 1, reason: 'not_installed' },
      { id: 'packoff', count: 2, reason: 'loading' },
      { id: 'provoff', count: 1, reason: 'loading' },
      { id: 'fail', count: 1, reason: 'loading' },
      { id: 'slow', count: 1, reason: 'loading' },
      { id: 'pending', count: 1, reason: 'not_loaded' },
      { id: 'avail', count: 1, reason: 'not_loaded' },
      { id: 'legacy', count: 1, reason: 'loading' },
      { id: 'fresh', count: 1, reason: 'loading', startup: startup('failed', { updatedAt: 99 }) },
    ],
  })
  const snapshot = {
    bootId: 'b', revision: 'r', availabilityRevision: 'a', pending: false, packs: [], now: 100,
    providers: {
      retired: { id: 'retired', label: 'Retired', packId: 'p0', packEnabled: false, enabled: false, available: false, startup: startup('disabled') },
      packoff: { id: 'packoff', label: 'PackOff', packId: 'p1', packEnabled: false, enabled: false, available: false, startup: startup('disabled') },
      provoff: { id: 'provoff', label: 'ProvOff', packId: 'p1', packEnabled: true, enabled: false, available: false, startup: startup('disabled') },
      fail: { id: 'fail', label: 'Fail', packId: 'p2', packEnabled: true, enabled: true, available: false, startup: startup('failed', { error: 'boom' }) },
      slow: { id: 'slow', label: 'Slow', packId: 'p2', packEnabled: true, enabled: true, available: false, startup: startup('timeout') },
      pending: { id: 'pending', label: 'Pending', packId: 'p2', packEnabled: true, enabled: true, available: false, startup: startup('loading') },
      avail: { id: 'avail', label: 'Avail', packId: 'p2', packEnabled: true, enabled: true, available: true, startup: startup('ready') },
      legacy: { id: 'legacy', label: 'Legacy', packId: 'p3', packEnabled: true, enabled: true, available: false, startup: startup('unsupported') },
      fresh: { id: 'fresh', label: 'Fresh', packId: 'p4', packEnabled: true, enabled: true, available: false, startup: startup('loading', { updatedAt: 5 }) },
    },
  }
  const merged = mergeHiddenWithStartup(summary, snapshot)
  const reasonOf = id => merged.providers.find(item => item.id === id).reason
  assert.equal(reasonOf('retired'), 'replaced_by_template')
  assert.equal(reasonOf('notinst'), 'not_installed')
  assert.equal(reasonOf('packoff'), 'pack_disabled')
  assert.equal(reasonOf('provoff'), 'provider_disabled')
  assert.equal(reasonOf('fail'), 'load_failed')
  assert.equal(reasonOf('slow'), 'load_timeout')
  assert.equal(reasonOf('pending'), 'loading')
  assert.equal(reasonOf('avail'), 'loading')
  assert.equal(reasonOf('legacy'), 'legacy_unsupported')
  // 摘要里的 startup 更新（99 > 5）时保留原项不覆盖
  assert.equal(reasonOf('fresh'), 'loading')
  // 快照整体缺失时保持服务端原因
  const untouched = mergeHiddenWithStartup(summary, null)
  assert.equal(untouched.providers.find(item => item.id === 'fail').reason, 'loading')
})

test('筛选计数、异常计数与轮询判定', () => {
  const hidden = normalizeHiddenSummary({
    providers: [
      { id: 'a', count: 1, reason: 'loading' },
      { id: 'b', count: 1, reason: 'not_loaded' },
      { id: 'c', count: 1, reason: 'not_installed' },
      { id: 'd', count: 1, reason: 'legacy_unsupported' },
      { id: 'e', count: 1, reason: 'pack_disabled' },
      { id: 'f', count: 1, reason: 'provider_disabled' },
      { id: 'g', count: 1, reason: 'load_failed' },
      { id: 'h', count: 1, reason: 'load_timeout' },
      { id: 'i', count: 2, reason: 'replaced_by_template' },
    ],
  })
  assert.deepEqual(hiddenFilterCounts(hidden), { all: 9, loading: 2, missing: 2, disabled: 2, broken: 2 })
  assert.equal(hiddenBrokenCount(hidden), 2)
  assert.equal(hiddenLoadingCount(hidden), 2)
  assert.equal(hiddenNeedsPolling(hidden), true)
  assert.equal(hiddenNeedsPolling(normalizeHiddenSummary({
    providers: [{ id: 'i', count: 1, reason: 'replaced_by_template' }],
  })), false)
})
