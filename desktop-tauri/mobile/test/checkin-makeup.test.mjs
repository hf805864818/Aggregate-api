// 手机端「定时补签 / 活动窗口重试」纯逻辑单测（N-17）。

import test from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'

register('./ts-resolve-hook.mjs', import.meta.url)

const {
  activityRetryEnabled,
  buildMakeupSavePayload,
  buildMakeupTogglePayload,
  defaultMakeupDraft,
  effectiveMakeupGap,
  groupMakeupRows,
  isMakeupEnabled,
  isMakeupPaused,
  makeupRows,
  previewMakeupGroups,
  savedMakeupGroups,
  summarizeMakeup,
  validateMakeupDraft,
} = await import('../src/core/checkin-makeup.ts')

function entry(overrides = {}) {
  return {
    id: 'sched-1',
    label: '早间计划',
    displayLabel: '早间计划',
    enabled: true,
    time: '00:05',
    timeEnd: '00:14',
    providers: ['alpha', 'beta'],
    providerTimes: {},
    providerRows: [
      { id: 'alpha', provider: 'alpha', kind: 'daily', label: 'Alpha', time: '00:05', timeEnd: '00:14', builtin: null, firedToday: false },
      { id: 'beta', provider: 'beta', kind: 'daily', label: 'Beta', time: '00:05', timeEnd: '00:14', builtin: null, firedToday: false },
    ],
    retryTime: '08:30',
    retryGapMinutes: 30,
    retryLimit: 2,
    lastFiredDate: null,
    lastFiredToday: false,
    pendingProviders: [],
    retryCount: 0,
    nextRunAt: null,
    lastResult: null,
    ...overrides,
  }
}

test('makeup_time_uses_later_of_retry_time_and_range_end_plus_gap', () => {
  const options = []
  const groups = previewMakeupGroups(entry(), options, { enabled: true, time: '08:30', gap: '30', limit: '2' })
  assert.equal(groups.length, 1)
  assert.equal(groups[0].rangeText, '00:05–00:14')
  assert.equal(groups[0].makeupTime, '08:30')
  const early = previewMakeupGroups(entry(), options, { enabled: true, time: '00:10', gap: '30', limit: '2' })
  assert.equal(early[0].makeupTime, '00:44')
  const zeroGap = previewMakeupGroups(entry(), options, { enabled: true, time: '00:10', gap: '0', limit: '2' })
  assert.equal(zeroGap[0].makeupTime, '00:15')
  const off = previewMakeupGroups(entry(), options, { enabled: false, time: '08:30', gap: '30', limit: '2' })
  assert.equal(off[0].makeupTime, '')
})

test('makeup_rows_respect_provider_times_and_group_by_range', () => {
  const data = entry({
    time: '00:05',
    timeEnd: '00:14',
    providers: ['alpha', 'beta', 'campaign:gamma'],
    providerTimes: { beta: '01:00' },
    providerRows: [
      { id: 'alpha', provider: 'alpha', kind: 'daily', label: 'Alpha', time: '00:05', timeEnd: '00:14', builtin: null, firedToday: false },
      { id: 'beta', provider: 'beta', kind: 'daily', label: 'Beta', time: '01:00', timeEnd: '01:09', builtin: null, firedToday: false },
      { id: 'campaign:gamma', provider: 'gamma', kind: 'campaign', label: 'Gamma', time: '00:05', timeEnd: '00:14', builtin: null, firedToday: false },
    ],
  })
  const rows = makeupRows(data, [])
  assert.equal(rows.find(r => r.id === 'beta').time, '01:00')
  assert.equal(rows.find(r => r.id === 'beta').timeEnd, '01:09')
  assert.equal(rows.find(r => r.id === 'campaign:gamma').kind, 'campaign')
  const groups = groupMakeupRows(rows)
  assert.equal(groups.length, 2)
  assert.equal(groups[0].rangeText, '00:05–00:14')
  assert.deepEqual(groups[0].rows.map(r => r.id), ['alpha', 'campaign:gamma'])
  assert.equal(groups[1].rangeText, '01:00–01:09')
  const saved = savedMakeupGroups(entry({ retryTime: '00:10', retryGapMinutes: 10 }), [])
  assert.equal(saved[0].makeupTime, '00:24')
  const overridden = savedMakeupGroups(entry({ providerRetryTimes: { alpha: '02:00', beta: '02:00' } }), [])
  assert.equal(overridden[0].makeupTime, '02:00')
})

test('makeup_and_retry_validation_bounds', () => {
  assert.equal(validateMakeupDraft('makeup', { enabled: false, time: 'bad', gap: 'x', limit: '0' }).valid, true)
  assert.equal(validateMakeupDraft('makeup', { enabled: true, time: '25:00', gap: '30', limit: '2' }).valid, false)
  assert.deepEqual(
    validateMakeupDraft('makeup', { enabled: true, time: '00:10', gap: '121', limit: '2' }).errors,
    ['gap'],
  )
  assert.equal(validateMakeupDraft('makeup', { enabled: true, time: '00:10', gap: '0', limit: '2' }).valid, true)
  assert.equal(validateMakeupDraft('retry', { enabled: true, time: '00:10', gap: '0', limit: '2' }).valid, false)
  assert.deepEqual(
    validateMakeupDraft('retry', { enabled: true, time: '00:10', gap: '10', limit: '21' }).errors,
    ['limit'],
  )
  assert.equal(validateMakeupDraft('retry', { enabled: true, time: '', gap: '10', limit: '20' }).valid, true)
})

test('makeup_save_payload_matches_desktop_semantics', () => {
  const data = entry({ retryTime: '08:30', retryGapMinutes: 30, retryLimit: 2 })
  const offMakeup = buildMakeupSavePayload(data, 'makeup', { enabled: false, time: '', gap: '30', limit: '2' })
  assert.equal(offMakeup.retryTime, '')
  assert.equal(offMakeup.retryGapMinutes, 30)
  assert.equal(offMakeup.retryLimit, 2)
  assert.equal(offMakeup.timeEnd, '00:14')
  assert.deepEqual(offMakeup.providers, ['alpha', 'beta'])

  const onMakeup = buildMakeupSavePayload(data, 'makeup', { enabled: true, time: '07:15', gap: '12', limit: '2' })
  assert.equal(onMakeup.retryTime, '07:15')
  assert.equal(onMakeup.retryGapMinutes, 12)

  const offRetry = buildMakeupSavePayload(data, 'retry', { enabled: false, time: '08:30', gap: '10', limit: '5' })
  assert.equal(offRetry.retryLimit, 0)
  assert.equal(offRetry.retryGapMinutes, 30)
  assert.equal(offRetry.retryTime, '08:30')

  const onRetry = buildMakeupSavePayload(data, 'retry', { enabled: true, time: '08:30', gap: '15', limit: '4' })
  assert.equal(onRetry.retryLimit, 4)
  assert.equal(onRetry.retryGapMinutes, 15)
  // 校验不通过时按关闭保存，不把非法值写进后端
  const invalid = buildMakeupSavePayload(data, 'retry', { enabled: true, time: '08:30', gap: '0', limit: '4' })
  assert.equal(invalid.retryLimit, 0)
  assert.equal(invalid.retryGapMinutes, 30)
})

test('toggle_payload_and_summary_and_defaults', () => {
  const data = entry({ retryTime: '', retryGapMinutes: 30, retryLimit: 2 })
  const on = buildMakeupTogglePayload(data, true, '08:30')
  assert.equal(on.retryTime, '08:30')
  const off = buildMakeupTogglePayload(entry(), false, '08:30')
  assert.equal(off.retryTime, '')
  assert.equal(off.retryGapMinutes, 30)
  assert.equal(buildMakeupTogglePayload(data, true, 'bad').retryTime, '00:10')

  assert.equal(isMakeupEnabled(data), false)
  assert.equal(isMakeupPaused(data, false), true)
  assert.equal(isMakeupPaused(data, true), false)
  assert.equal(activityRetryEnabled(data), true)
  assert.equal(activityRetryEnabled(entry({ retryGapMinutes: 0, retryLimit: 2 })), false)
  assert.equal(effectiveMakeupGap(entry({ retryGapMinutes: 0 })), 1)

  const summary = summarizeMakeup(entry({ retryCount: 3, retryExhausted: ['a', 'b'] }), true)
  assert.equal(summary.makeupEnabled, true)
  assert.equal(summary.waitingCount, 3)
  assert.equal(summary.exhaustedCount, 2)
  const pausedSummary = summarizeMakeup(entry({ retryCount: 3, retryExhausted: ['a'] }), false)
  assert.equal(pausedSummary.activityActive, false)
  assert.equal(pausedSummary.waitingCount, 0)
  assert.equal(pausedSummary.exhaustedCount, 0)

  const retryDraft = defaultMakeupDraft(entry({ retryTime: '', retryGapMinutes: 0, retryLimit: 0 }), 'retry', '08:30')
  assert.deepEqual(retryDraft, { enabled: false, time: '08:30', gap: '10', limit: '3' })
  const makeupDraft = defaultMakeupDraft(entry({ retryTime: '', retryGapMinutes: 0 }), 'makeup', '08:30')
  assert.equal(makeupDraft.time, '08:30')
  assert.equal(makeupDraft.gap, '0')
})
