// G-06 / N-13 请求日志增强的纯逻辑单测。
// 跑法：npm --prefix desktop-tauri/mobile run test:unit
// 或：node --test desktop-tauri/mobile/test/request-enhance.test.mjs

import test from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'

register('./ts-resolve-hook.mjs', import.meta.url)
const logic = await import('../src/core/request-enhance.ts')

const FILTERS = () => ({ ...logic.DEFAULT_REQUEST_FILTERS })

test('date_range_query_matches_desktop_contract', () => {
  const now = new Date(2026, 11, 16, 12, 0, 0) // 2026-12-16 local
  assert.deepEqual(logic.dateRangeQuery('all', logic.defaultCustomDates(now), now), {})
  assert.deepEqual(
    { ...logic.dateRangeQuery('today', logic.defaultCustomDates(now), now) },
    { startDate: '2026-12-16', endDate: '2026-12-16' },
  )
  assert.deepEqual(
    { ...logic.dateRangeQuery('yesterday', logic.defaultCustomDates(now), now) },
    { startDate: '2026-12-15', endDate: '2026-12-15' },
  )
  assert.deepEqual(
    { ...logic.dateRangeQuery('7', logic.defaultCustomDates(now), now) },
    { startDate: '2026-12-10', endDate: '2026-12-16' },
  )
  assert.deepEqual(
    { ...logic.dateRangeQuery('30', logic.defaultCustomDates(now), now) },
    { startDate: '2026-11-17', endDate: '2026-12-16' },
  )
  assert.deepEqual(
    { ...logic.dateRangeQuery('month', logic.defaultCustomDates(now), now) },
    { startDate: '2026-12-01', endDate: '2026-12-16' },
  )
  assert.deepEqual(
    { ...logic.dateRangeQuery('custom', { start: '2026-01-02', end: '2026-01-05' }, now) },
    { startDate: '2026-01-02', endDate: '2026-01-05' },
  )
  assert.equal(logic.defaultCustomDates(now).start, '2026-12-10')
  assert.equal(logic.defaultCustomDates(now).end, '2026-12-16')
  assert.deepEqual(logic.updateCustomDates({ start: '2026-01-01', end: '2026-01-10' }, { start: '2026-01-20' }), {
    start: '2026-01-20', end: '2026-01-20',
  })
  assert.deepEqual(logic.validCustomDates({ start: '2026-01-10', end: '2026-01-01' }), null)
  assert.equal(logic.readSavedRange(), 'all')
  assert.equal(logic.readSavedPageSize(), 50)
  const saved = logic.readSavedCustomDates()
  assert.equal(logic.isDayKey(saved.start), true)
  assert.equal(logic.isDayKey(saved.end), true)
})

test('source_filter_params_cover_all_desktop_fields', () => {
  const now = new Date(2026, 11, 16, 12, 0, 0)
  const filters = {
    ...FILTERS(),
    status: 'error',
    stream: 'non_stream',
    event: 'privacy',
    origin: 'gateway',
    provider: 'workbuddy',
    model: 'claude-sonnet-4-5',
    client: logic.UNKNOWN_CLIENT,
    clientIp: ' 192.168.1.10 ',
    apiKey: 'key:k1',
  }
  const params = logic.buildRequestFilterParams(filters, 'custom', {
    start: '2026-12-01', end: '2026-12-16', productionOnly: true, completedOnly: true,
  }, false, now)
  assert.equal(params.get('startDate'), '2026-12-01')
  assert.equal(params.get('endDate'), '2026-12-16')
  assert.equal(params.get('productionOnly'), '1')
  assert.equal(params.get('completedOnly'), '1')
  assert.equal(params.get('status'), 'error')
  assert.equal(params.get('stream'), 'non_stream')
  assert.equal(params.get('event'), 'privacy')
  assert.equal(params.get('origin'), 'gateway')
  assert.equal(params.get('provider'), 'workbuddy')
  assert.equal(params.get('model'), 'claude-sonnet-4-5')
  assert.equal(params.get('client'), '')
  assert.equal(params.has('client'), true)
  assert.equal(params.get('clientIp'), '192.168.1.10')
  assert.equal(params.get('apiKey'), 'key:k1')

  // runningOnly 覆盖 status 且去掉 completedOnly（与桌面 buildFilterParams 一致）
  const running = logic.buildRequestFilterParams(filters, 'custom', {
    start: '2026-12-01', end: '2026-12-16', productionOnly: true, completedOnly: true,
  }, true, now)
  assert.equal(running.get('status'), 'running')
  assert.equal(running.has('completedOnly'), false)
  assert.equal(running.get('productionOnly'), '1')

  // 全部来源客户端不带 client 参数
  const plain = logic.buildRequestFilterParams(FILTERS(), 'all', logic.defaultCustomDates(now), false, now)
  assert.equal(plain.has('client'), false)
  assert.equal(plain.toString(), '')
})

test('list_and_clear_query_builders', () => {
  const now = new Date(2026, 11, 16, 12, 0, 0)
  const state = {
    filters: { ...FILTERS(), provider: 'zcode' },
    range: '7',
    custom: logic.defaultCustomDates(now),
    runningOnly: false,
  }
  const list = logic.buildRequestListParams(state, { offset: 50, limit: 100, summary: 'facets' }, now)
  assert.equal(list.get('offset'), '50')
  assert.equal(list.get('limit'), '100')
  assert.equal(list.get('view'), 'list')
  assert.equal(list.get('summary'), 'facets')
  assert.equal(list.get('startDate'), '2026-12-10')
  assert.equal(list.get('endDate'), '2026-12-16')
  assert.equal(list.get('provider'), 'zcode')

  // 无筛选：必须显式带 all=1
  const bareState = { filters: FILTERS(), range: 'all', custom: logic.defaultCustomDates(now), runningOnly: false }
  const bareQuery = new URLSearchParams(logic.buildClearRequestQuery(bareState, {
    clearRaw: true, clearRequests: false, clearReports: false,
  }, now))
  assert.equal(bareQuery.get('all'), '1')
  assert.equal(bareQuery.get('clearRaw'), '1')
  assert.equal(bareQuery.get('clearRequests'), '0')
  assert.equal(bareQuery.get('clearReports'), '0')

  // 清请求记录时 raw 自动联动；筛选态下报表不能重置
  const filteredQuery = new URLSearchParams(logic.buildClearRequestQuery(state, {
    clearRaw: false, clearRequests: true, clearReports: true,
  }, now))
  assert.equal(filteredQuery.get('clearRaw'), '1')
  assert.equal(filteredQuery.get('clearRequests'), '1')
  assert.equal(filteredQuery.get('clearReports'), '0')
  assert.equal(filteredQuery.get('all'), null)
  assert.equal(filteredQuery.get('provider'), 'zcode')
  assert.equal(filteredQuery.get('startDate'), '2026-12-10')

  // 无筛选时列表明细与报表可以一起清
  const fullQuery = new URLSearchParams(logic.buildClearRequestQuery(bareState, {
    clearRaw: false, clearRequests: false, clearReports: true,
  }, now))
  assert.equal(fullQuery.get('clearRaw'), '0')
  assert.equal(fullQuery.get('clearRequests'), '0')
  assert.equal(fullQuery.get('clearReports'), '1')
  assert.equal(fullQuery.get('all'), '1')
})

test('status_tab_mapping', () => {
  const base = FILTERS()
  assert.equal(logic.statusTabOf(base, false), 'all')
  assert.equal(logic.statusTabOf({ ...base, status: 'error' }, false), 'error')
  assert.equal(logic.statusTabOf({ ...base, status: 'error' }, true), 'running')
  const err = logic.applyStatusTab(base, 'error')
  assert.equal(err.filters.status, 'error')
  assert.equal(err.runningOnly, false)
  const run = logic.applyStatusTab({ ...base, status: 'error' }, 'running')
  assert.equal(run.filters.status, '')
  assert.equal(run.runningOnly, true)
  const all = logic.applyStatusTab({ ...base, status: 'error' }, 'all')
  assert.equal(all.filters.status, '')
  assert.equal(all.runningOnly, false)
})

test('summary_normalization_and_counts', () => {
  const summary = logic.normalizeRequestSummary({
    total: '10', completed: 8, ok: 7, failed: 2, running: 2, stream: 5,
    nonStream: 5, retried: 3, sensitive: 1, privacy: 4, costUsd: 0.125,
  })
  assert.deepEqual(summary, {
    total: 10, completed: 8, ok: 7, failed: 2, running: 2, stream: 5,
    nonStream: 5, retried: 3, sensitive: 1, privacy: 4, costUsd: 0.125,
  })
  assert.equal(logic.normalizeRequestSummary(null), null)
  assert.equal(logic.normalizeRequestSummary({ costUsd: null }).costUsd, null)
  assert.equal(logic.normalizeRequestSummary({ total: -3, failed: 'x' }).total, 0)
})

test('phase_helpers_follow_request_phase_contract', () => {
  assert.equal(logic.phaseOf({ phase: ' Waiting ' }), 'waiting')
  assert.equal(logic.phaseOf({ phase: 'waiting' }), 'waiting')
  assert.equal(logic.phaseOf({ phase: 'bogus' }), '')
  assert.equal(logic.phaseElapsedText(null), '')
  assert.equal(logic.phaseElapsedText(0), '1秒')
  assert.equal(logic.phaseElapsedText(1500), '1秒')
  assert.equal(logic.phaseElapsedText(65000), '1分5秒')
  assert.equal(logic.phaseElapsedMsOf({ phaseElapsedMs: 1234 }, 999999), 1234)
  assert.equal(logic.phaseElapsedMsOf({ phaseElapsedMs: null, phaseStartedAt: 1000 }, 4500), 3500)
  assert.equal(logic.phaseElapsedMsOf({ phaseElapsedMs: null }, 4500), null)

  // 只在途行按本地时钟推进阶段计时
  const running = { status: 0, phase: 'waiting', phaseElapsedMs: 1000 }
  assert.equal(logic.withPhaseDrift(running, 500).phaseElapsedMs, 1500)
  const done = { status: 200, phase: 'waiting', phaseElapsedMs: 1000 }
  assert.equal(logic.withPhaseDrift(done, 500).phaseElapsedMs, 1000)
  assert.equal(logic.withPhaseDrift(running, 0).phaseElapsedMs, 1000)
})

test('phase_timeline_states', () => {
  const states = row => logic.phaseTimelineOf(row).map(step => step.state)
  assert.deepEqual(states({ status: 0, phase: 'connecting' }), ['active', 'pending', 'pending'])
  assert.deepEqual(states({ status: 0, phase: 'queued' }), ['done', 'active', 'pending'])
  assert.deepEqual(states({ status: 0, phase: 'waiting' }), ['done', 'active', 'pending'])
  assert.deepEqual(states({ status: 0, phase: 'streaming' }), ['done', 'done', 'active'])
  assert.deepEqual(states({ status: 0, phase: 'retrying' }), ['done', 'active', 'pending'])
  assert.deepEqual(states({ status: 200 }), ['done', 'done', 'done'])
  assert.deepEqual(states({ status: 502, error: 'upstream' }), ['done', 'failed', 'pending'])
  assert.deepEqual(states({ status: 200, error: 'body failed' }), ['done', 'failed', 'pending'])
})

test('request_running_ok_and_stream_state', () => {
  assert.equal(logic.isRequestRunning({ status: 0 }), true)
  assert.equal(logic.isRequestRunning({}), true)
  assert.equal(logic.isRequestRunning({ status: 200 }), false)
  assert.equal(logic.isRequestOk({ status: 200 }), true)
  assert.equal(logic.isRequestOk({ status: 200, error: 'eof' }), false)
  assert.equal(logic.isRequestOk({ status: 500 }), false)
  assert.equal(logic.resolveStreamState({ isStream: true }), 'stream')
  assert.equal(logic.resolveStreamState({ isStream: false }), 'non_stream')
  assert.equal(logic.resolveStreamState({ firstResponseMs: 100, durationMs: 500 }), 'stream')
  assert.equal(logic.resolveStreamState({ firstResponseMs: 500, durationMs: 500 }), 'unknown')
})

test('timing_waterfall_and_speed', () => {
  const now = 10_000
  assert.deepEqual(logic.timingWaterfallOf({ status: 500, durationMs: 120, error: 'bad' }, now), { kind: 'failed', totalMs: 120 })
  assert.deepEqual(logic.timingWaterfallOf({ status: 200, isStream: false, durationMs: 800 }, now), { kind: 'non_stream', totalMs: 800 })
  const split = logic.timingWaterfallOf({
    status: 200, ts: 1000, durationMs: 3000, firstResponseMs: 900, isStream: true,
    completionTokens: 100, decodeTokens: 90, decodeMs: 1500, decodeStatus: 'exact',
  }, now)
  assert.equal(split.kind, 'split')
  assert.equal(split.ttftPct, 30)
  assert.equal(split.genMs, 2100)
  assert.equal(split.genPct, 70)
  assert.equal(split.speed, '60.0 tok/s')
  assert.equal(logic.timingWaterfallOf({ status: 0, ts: 9000, phase: 'waiting' }, now).kind, 'running_wait')
  assert.equal(logic.timingWaterfallOf({ status: 200, durationMs: 500 }, now).kind, 'unknown')
  assert.equal(logic.formatDurationExact(1500), '1秒500ms')
  assert.equal(logic.formatDurationExact(65000), '1分5秒')

  assert.equal(logic.measureRequestSpeed({ isStream: false, completionTokens: 10 }).reason, 'non_stream')
  assert.equal(logic.measureRequestSpeed({
    isStream: true, decodeTokens: 50, decodeMs: 2000, decodeStatus: 'estimated',
  }).text, '≈ 25.0 tok/s')
  assert.equal(logic.measureRequestSpeed({
    completionTokens: 40, durationMs: 2000, firstResponseMs: 1000,
  }).text, '40.0 tok/s')
})

test('raw_bodies_and_clear_preview_normalization', () => {
  assert.equal(logic.utf8ByteLength('abc中文😀'), Buffer.byteLength('abc中文😀', 'utf8'))
  assert.equal(logic.formatByteSize(2048), '2 KB')
  const emoji = 'a'.repeat(1023) + '😀' + 'b'.repeat(10)
  const ranges = logic.splitSafeRanges(emoji, 1024)
  assert.equal(ranges[0][1], 1025)
  assert.equal(emoji.slice(ranges[0][0], ranges[0][1]).endsWith('😀'), true)

  const raw = logic.normalizeRawBodies({ id: 'r1', requestBody: '{"a":1}', responseBody: '', truncated: true })
  assert.deepEqual(raw, { id: 'r1', requestBody: '{"a":1}', responseBody: '', truncated: true })
  assert.equal(logic.hasRawBodies(raw), true)
  assert.equal(logic.hasRawBodies(logic.normalizeRawBodies({ id: 'r2' })), false)
  assert.equal(logic.normalizeRawBodies('bad'), null)

  const debug = logic.normalizeDebugTraffic({
    id: 'r1', url: 'https://up.example/v1', provider: 'p', status: 200,
    requestHeaders: { authorization: '[redacted]' }, requestBody: { model: 'm' },
    responseHeaders: { 'content-type': 'text/event-stream' }, responseBody: 'data: ok',
    truncated: false,
  })
  assert.equal(logic.hasDebugTraffic(debug), true)
  assert.equal(logic.debugTrafficSegments(debug).length, 4)
  assert.match(logic.debugTrafficSegments(debug)[0].text, /\[redacted\]/)
  assert.equal(logic.normalizeDebugTraffic({}).url, '')
  assert.equal(logic.hasDebugTraffic(logic.normalizeDebugTraffic({})), false)

  const preview = logic.normalizeClearPreview({
    all: 12, raw: 3, downstreamRaw: 5, upstreamRaw: 2,
    reportDays: 7, reportTokens: '1000', creditRows: 2, dbBytes: 4096, vacuumRunning: true,
  })
  assert.deepEqual(preview, {
    all: 12, raw: 3, downstreamRaw: 5, upstreamRaw: 2,
    reportDays: 7, reportTokens: 1000, creditRows: 2, dbBytes: 4096, vacuumRunning: true,
  })
  assert.equal(logic.normalizeClearPreview({ all: 1 }), null)

  assert.equal(logic.isNotFoundError({ status: 404 }), true)
  assert.equal(logic.isNotFoundError(new Error('未找到该请求的原始报文（id: x）')), true)
  assert.equal(logic.isNotFoundError(new Error('boom')), false)
})
