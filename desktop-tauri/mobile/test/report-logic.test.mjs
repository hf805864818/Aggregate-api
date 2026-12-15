import test from 'node:test'
import assert from 'node:assert/strict'

const L = await import('../src/core/report-logic.ts')

const fmt = (n) => String(n)

test('report query paths: range, custom dates, origin, filters', () => {
  assert.deepEqual(L.reportSummaryPath({ range: '7' }), { ok: true, path: '/api/stats/summary?range=7' })
  assert.deepEqual(
    L.reportSummaryPath({ range: '7', origin: 'local_direct' }),
    { ok: true, path: '/api/stats/summary?range=7&origin=local_direct' },
  )
  assert.deepEqual(
    L.reportSummaryPath({ range: 'custom', dates: { start: '2026-12-01', end: '2026-12-07' }, origin: 'gateway', view: 'sourceDetail', client: 'claude-code' }),
    { ok: true, path: '/api/stats/summary?range=custom&startDate=2026-12-01&endDate=2026-12-07&origin=gateway&view=sourceDetail&client=claude-code' },
  )
  assert.equal(L.reportSummaryPath({ range: 'custom', dates: { start: '2026-12-07', end: '2026-12-01' } }).ok, false)
  assert.equal(L.reportSummaryPath({ range: 'custom' }).ok, false)
  assert.deepEqual(L.reportSummaryPath({ range: 'all', origin: 'all' }), { ok: true, path: '/api/stats/summary?range=all' })
  assert.deepEqual(
    L.reportCreditsPath('30'),
    { ok: true, path: '/api/stats/credits?range=30' },
  )
  assert.deepEqual(
    L.reportCreditsPath('custom', { start: '2026-11-01', end: '2026-11-30' }),
    { ok: true, path: '/api/stats/credits?range=custom&startDate=2026-11-01&endDate=2026-11-30' },
  )
})

test('custom date update: validates, swaps/clamps crossing ends', () => {
  assert.equal(L.isDayKey('2026-02-28'), true)
  assert.equal(L.isDayKey('2026-02-30'), false)
  assert.equal(L.isDayKey('2026-2-3'), false)
  const base = { start: '2026-12-01', end: '2026-12-07' }
  assert.deepEqual(L.updateCustomDates(base, { start: '2026-12-03' }), { start: '2026-12-03', end: '2026-12-07' })
  assert.deepEqual(L.updateCustomDates(base, { start: '2026-12-09' }), { start: '2026-12-09', end: '2026-12-09' })
  assert.deepEqual(L.updateCustomDates(base, { end: '2026-11-20' }), { start: '2026-11-20', end: '2026-11-20' })
  assert.equal(L.updateCustomDates(base, { start: 'bad' }), base)
  assert.deepEqual(L.defaultCustomDates(new Date(2026, 11, 16)), { start: '2026-12-10', end: '2026-12-16' })
})

test('overview view sums cache read / active days / success rate', () => {
  const summary = {
    overview: { requests: 10, successful: 9, tokens: 1000, costUsd: 0.5, activeDays: 3, streak: 2, topModel: { model: 'm1', tokens: 800, percentage: 0.8 } },
    dailyTrend: [{ date: '2026-12-14' }, { date: '2026-12-15' }, { date: '2026-12-16' }],
  }
  const view = L.overviewView(summary)
  assert.equal(view.successRate, 0.9)
  assert.equal(view.cacheRead, null)
  assert.equal(view.cacheRate, null)
  assert.equal(view.totalDays, 3)
  assert.equal(view.topModel.model, 'm1')
  // 概览未带缓存时从 clients 汇总（仅当 clients 请求数之和等于总请求数）
  const withClients = L.overviewView({
    ...summary,
    clients: [{ requests: 6, promptTokens: 400, cacheReadTokens: 100 }, { requests: 4, promptTokens: 100, cacheReadTokens: 0 }],
  })
  assert.equal(withClients.cacheRead, 100)
  assert.equal(withClients.cacheInput, 500)
  assert.equal(withClients.cacheRate, 0.2)
  const explicit = L.overviewView({ overview: { ...summary.overview, promptTokens: 200, cacheReadTokens: 50 }, clients: [] })
  assert.equal(explicit.cacheRate, 0.25)
  assert.equal(L.formatPercentRate(1.234), '123.4%')
  assert.equal(L.formatPercentRate(null), '—')
  assert.equal(L.formatSpeedRate(12.34), '12.3 tok/s')
})

test('rank view sorts by tokens, applies limit and share footnote', () => {
  const list = [
    { id: 'a', label: 'A', totalTokens: 300, requests: 3, costUsd: 0.1 },
    { id: 'b', label: 'B', totalTokens: 500, requests: 5 },
    { id: 'c', label: 'C', totalTokens: 0, requests: 2 },
    { id: 'd', label: '', totalTokens: 200, requests: 1 },
  ]
  const view = L.rankView(list, 2, fmt, '未知')
  assert.equal(view.rows.length, 3)
  assert.deepEqual(view.rows.map(r => r.id), ['b', 'a', 'd'])
  assert.deepEqual(view.shown.map(r => r.id), ['b', 'a'])
  assert.equal(view.total, 1000)
  assert.equal(view.shownShare, 0.8)
  assert.equal(view.rows[0].percentText, '50.0%')
  assert.equal(view.rows[2].name, 'd')
  const all = L.rankView(list, 0, fmt, '未知')
  assert.equal(all.shown.length, 3)
  assert.equal(all.shownShare, 1)
  assert.equal(L.rankView(undefined, 5, fmt, '未知').rows.length, 0)
})

test('donut view merges small slices under threshold and keeps full rows', () => {
  const list = [
    { id: 'big', label: 'Big', totalTokens: 960, requests: 10 },
    { id: 'mid', label: 'Mid', totalTokens: 30, requests: 2 },
    { id: 'tiny1', label: 'T1', totalTokens: 6, requests: 1 },
    { id: 'tiny2', label: 'T2', totalTokens: 4, requests: 1 },
  ]
  const other = c => `Other(${c})`
  const view = L.donutView(list, 1, '未知', other)
  assert.equal(view.total, 1000)
  assert.equal(view.count, 4)
  assert.equal(view.mergedCount, 2)
  assert.equal(view.rows.length, 4)
  assert.equal(view.data.length, 3)
  const otherSlice = view.data.find(d => d.other)
  assert.equal(otherSlice.name, 'Other(2)')
  assert.equal(otherSlice.tokens, 10)
  assert.equal(otherSlice.percentage, 0.01)
  assert.equal(view.data[0].percentage, 0.96)
  // 关闭合并（threshold 0）
  const unmerged = L.donutView(list, 0, '未知', other)
  assert.equal(unmerged.data.length, 4)
  assert.equal(unmerged.mergedCount, 0)
  assert.equal(L.donutView([], 1, '未知', other), null)
  assert.equal(L.formatUsagePercent(0.0005), '<0.1%')
})

test('merge rules sanitize and merge list display', () => {
  const clean = L.sanitizeMergeRules({ a: 'b', b: 'c', self: 'self', empty: '', x: 'y' })
  // 链式规则 a→b 且 b→c：保留最终目标 b→c，丢弃链头 a→b
  assert.deepEqual(clean, { b: 'c', x: 'y' })
  const models = [
    { model: 'gpt-5', label: 'gpt-5', totalTokens: 100, requests: 2 },
    { model: 'gpt-5-mini', label: 'gpt-5-mini', totalTokens: 50, requests: 3 },
  ]
  const merged = L.applyMergeRules(models, { 'gpt-5-mini': 'gpt-5' }, 'model', '未知模型')
  assert.equal(merged.length, 1)
  assert.equal(merged[0].model, 'gpt-5')
  assert.equal(merged[0].totalTokens, 150)
  assert.equal(merged[0].requests, 5)
  assert.deepEqual(merged[0].mergedSources, ['gpt-5-mini'])
  assert.equal(L.applyMergeRules(undefined, {}, 'model', '未知模型'), undefined)
  const options = L.mergeOptions([{ id: 'p1', label: 'P1', totalTokens: 10 }, { id: '', label: '', totalTokens: 5 }], 'provider', '未知')
  assert.equal(options.length, 1)
})

test('heatmap levels, day grid, week/month matrices', () => {
  assert.deepEqual(L.heatLevelsFor(0), [0, 1, 2, 3, Infinity])
  const th = L.heatLevelsFor(100)
  assert.deepEqual(th, [0, 25, 50, 75, Infinity])
  assert.equal(L.heatLevelOf(0, th), 0)
  assert.equal(L.heatLevelOf(10, th), 1)
  assert.equal(L.heatLevelOf(25, th), 1)
  assert.equal(L.heatLevelOf(60, th), 3)
  assert.equal(L.heatLevelOf(100, th), 4)
  const days = [
    { date: '2026-12-14', requests: 1, tokens: 10, costUsd: 0.01 },
    { date: '2026-12-15', requests: 3, tokens: 100, costUsd: 0.1 },
    { date: '2026-12-16', requests: 0, tokens: 0, costUsd: 0 },
  ]
  // 2026-12-14 是周一：无前置补位
  const grid = L.buildDayHeatmap(days, 'tokens')
  assert.equal(grid.cols, 1)
  assert.equal(grid.cells.length, 7)
  assert.equal(grid.cells[0].date, '2026-12-14')
  assert.equal(grid.cells[1].level, 4)
  assert.equal(grid.cells[2].level, 0)
  assert.equal(grid.cells[3], null)
  const reqGrid = L.buildDayHeatmap(days, 'requests')
  assert.equal(reqGrid.cells[0].level, 1) // 1/3 -> 阈值 [0,1,2,3,∞] 的第 1 档
  const padded = L.buildDayHeatmap([{ date: '2026-12-16', requests: 1, tokens: 1, costUsd: 0 }], 'tokens')
  assert.equal(padded.cells[0], null)
  assert.equal(padded.cells[2].date, '2026-12-16')
  assert.equal(L.buildDayHeatmap([], 'tokens'), null)
  assert.equal(L.weekOfYear(new Date(2026, 0, 1, 12)), 1)
  const weeks = L.buildWeekMatrix([{ year: 2026, week: 2, requests: 4, tokens: 40, costUsd: 0.2 }], 'tokens', 2026, 3)
  assert.equal(weeks.length, 1)
  assert.equal(weeks[0].cells.length, 52)
  assert.equal(weeks[0].cells[1].tokens, 40)
  assert.equal(weeks[0].cells[1].level, 4)
  assert.equal(weeks[0].cells[5].future, true)
  const months = L.buildMonthMatrix([{ year: 2026, month: 12, requests: 2, tokens: 20, costUsd: 0 }], 'tokens', 2026, 12)
  assert.equal(months[0].cells[11].level, 4)
  assert.equal(months[0].cells[0].future, false)
  const fallbackWeeks = L.weeksFromHeatmap([{ date: '2026-01-05', requests: 1, tokens: 5, costUsd: 0 }])
  assert.equal(fallbackWeeks[0].week, 1)
})

test('cache rates and 24h trend stats', () => {
  const cells = L.cacheRateCells({ last10m: { hitTokens: 50, inputTokens: 100, rate: 0.5 }, last24h: { hitTokens: 0, inputTokens: 0, rate: 0 } })
  assert.equal(cells.length, 4)
  assert.equal(cells[0].rate, 0.5)
  assert.equal(cells[1].rate, null)
  assert.equal(cells[1].hasInput, false)
  const hours = [
    { hour: '2026-12-16T01:00', inputTokens: 100, hitTokens: 20, rate: 0.2, totalTokens: 300, requests: 2, speedDecodeTokens: 500, speedDecodeMs: 1000, tokensPerSec: 12 },
    { hour: '2026-12-16T02:00', inputTokens: 300, hitTokens: 180, rate: 0.6, totalTokens: 700, requests: 3, speedDecodeTokens: 1000, speedDecodeMs: 1000 },
  ]
  const stats = L.cacheTrendStats(hours)
  assert.equal(stats.latestRate, 0.6)
  assert.equal(stats.overallRate, 0.5)
  assert.equal(stats.totalTokens, 1000)
  assert.equal(stats.requests, 5)
  assert.equal(stats.avgSpeed, 750) // 1500 tokens / 2000ms
  assert.equal(stats.points[0].speed, 12)
  assert.equal(stats.points[1].speed, 1000)
  const empty = L.cacheTrendStats(undefined)
  assert.equal(empty.hasHours, false)
  assert.equal(empty.requests, null)
  assert.equal(empty.avgSpeed, null)
})

test('daily trend view: dimensions, metric, selected item, totals', () => {
  const summary = {
    models: [
      { model: 'm1', label: 'Model 1', totalTokens: 300, requests: 3 },
      { model: 'm2', label: 'Model 2', totalTokens: 100, requests: 1 },
    ],
    dailyTrend: [
      { date: '2026-12-15', tokens: 200, requests: 2, costUsd: 0.2, successRate: 1, models: [{ model: 'm1', tokens: 200, requests: 2 }] },
      { date: '2026-12-16', tokens: 200, requests: 2, costUsd: 0.4, successRate: 0.5, models: [{ model: 'm1', tokens: 100, requests: 1 }, { model: 'm2', tokens: 100, requests: 1 }] },
    ],
  }
  const labels = { model: '未知模型', client: '未记录客户端', apiKey: '历史未记录 Key' }
  const all = L.dailyTrendView(summary, 'models', 'tokens', '__all__', labels)
  assert.deepEqual(all.rows.map(r => r.value), [200, 200])
  assert.equal(all.total, 400)
  assert.equal(all.average, 200)
  assert.equal(all.options.length, 2)
  assert.equal(all.options[0].id, 'm1')
  assert.ok(Math.abs(all.totalCostUsd - 0.6) < 1e-9)
  const onlyM2 = L.dailyTrendView(summary, 'models', 'tokens', 'm2', labels)
  assert.deepEqual(onlyM2.rows.map(r => r.value), [0, 100])
  assert.equal(onlyM2.total, 100)
  const reqs = L.dailyTrendView(summary, 'models', 'requests', '__all__', labels)
  assert.deepEqual(reqs.rows.map(r => r.value), [2, 2])
  // 客户端维度：实体 id 与 source_breakdown 的 tokens 字段
  const clients = L.dailyTrendView({
    clients: [{ id: 'claude-code', label: 'Claude Code', tokens: 300 }],
    dailyTrend: [{ date: '2026-12-16', tokens: 300, requests: 1, clients: [{ id: 'claude-code', label: 'Claude Code', tokens: 300, requests: 1 }] }],
  }, 'clients', 'tokens', 'claude-code', labels)
  assert.equal(clients.total, 300)
  assert.equal(clients.rows[0].value, 300)
  // 未知项归并
  const unknown = L.dailyTrendView({
    dailyTrend: [{ date: '2026-12-16', tokens: 50, requests: 1, apiKeys: [{ id: '', filterValue: 'unknown', tokens: 50, requests: 1 }] }],
  }, 'apiKeys', 'tokens', '__all__', labels)
  assert.equal(unknown.rows[0].value, 50)
  assert.equal(unknown.options[0].label, '历史未记录 Key')
  assert.equal(L.dailyTrendView(null, 'models', 'tokens', '__all__', labels).hasData, false)
})

test('source rows and detail extraction', () => {
  const rows = L.sourceRows([
    { id: 'claude-code', label: 'Claude Code', totalTokens: 300, requests: 3 },
    { id: '', label: '', totalTokens: 100, requests: 1 },
  ], 'clients', 'tokens')
  assert.equal(rows[0].name, 'Claude Code')
  assert.equal(rows[1].name, '未记录客户端')
  assert.equal(rows[0].percentText, '75.0%')
  const keyRows = L.sourceRows([
    { id: 'k1', filterValue: 'key:k1', label: 'K1', source: 'key', state: 'enabled', totalTokens: 10, requests: 1 },
    { id: 'none', filterValue: 'none', source: 'none', totalTokens: 20, requests: 2 },
  ], 'apiKeys', 'requests')
  assert.equal(keyRows[0].name, '免鉴权调用')
  assert.equal(keyRows[0].percentText, '66.7%')
  assert.equal(keyRows[1].state, 'enabled')
  const detail = L.sourceDetailOf({
    clientDetail: { id: 'c1', label: 'C1', requests: 2, totalTokens: 100, costUsd: 0.3, modelsComplete: true, apiKeysComplete: false, models: [{ model: 'm', totalTokens: 100, requests: 2 }], apiKeys: [] },
  }, 'clients', 'c1')
  assert.equal(detail.kind, 'ready')
  assert.equal(detail.complete, false)
  assert.equal(detail.models.length, 1)
  const missing = L.sourceDetailOf({ clientDetail: { id: 'other' } }, 'clients', 'c1')
  assert.equal(missing.kind, 'none')
  assert.equal(L.sourceDetailOf({}, 'clientIps', '1.2.3.4').kind, 'unsupported')
  const keyDetail = L.sourceDetailOf({
    apiKeyDetail: { filterValue: 'key:1', requests: 1, totalTokens: 5, detailsComplete: true, clients: [], models: [] },
  }, 'apiKeys', 'key:1')
  assert.equal(keyDetail.complete, true)
  assert.equal(keyDetail.sub.title, 'clients')
})

test('credit report diffing, stats, paging and view', () => {
  const accounts = [
    {
      id: 'a1', label: 'a1', creditUsed: 15, resets: 1, partial: false,
      daily: [
        { date: '2026-12-15', creditUsed: 10, resets: 0, partial: false },
        { date: '2026-12-16', creditUsed: 5, resets: 1, partial: false },
      ],
    },
    {
      id: 'a2', label: 'a2', creditUsed: 2, resets: 0, partial: true,
      daily: [
        { date: '2026-12-15', creditUsed: 0, resets: 0, partial: true },
        { date: '2026-12-16', creditUsed: 2, resets: 0, partial: false },
      ],
    },
  ]
  const points = L.creditByDay(accounts)
  assert.equal(points.get('2026-12-15').value, 10) // partial 且 0 不计为读数
  assert.equal(points.get('2026-12-15').partial, true)
  assert.equal(points.get('2026-12-16').value, 7)
  assert.equal(points.get('2026-12-16').resets, 1)
  const stats = L.creditDayStats(points)
  assert.equal(stats.measured, 2)
  assert.equal(stats.average, 8.5)
  // peak 并列时取更早日期
  assert.deepEqual(stats.peak, { date: '2026-12-15', value: 10 })
  const window = L.creditDayWindow('2026-11-17', '2026-12-16', 0, points)
  assert.equal(window.pages, 1)
  assert.equal(window.rows.length, 30)
  assert.equal(window.rows[29].date, '2026-12-16')
  assert.equal(window.rows[29].value, 7)
  const multi = L.creditDayWindow('2026-11-01', '2026-12-16', 0, points)
  assert.equal(multi.pages, 2)
  assert.equal(multi.rows.length, 30)
  assert.equal(multi.rows[0].date, '2026-11-17')
  assert.equal(multi.rows[29].date, '2026-12-16')
  const page2 = L.creditDayWindow('2026-11-01', '2026-12-16', 1, points)
  assert.equal(page2.page, 1)
  assert.equal(page2.rows[0].date, '2026-11-01')
  assert.equal(page2.rows[page2.rows.length - 1].date, '2026-11-16')
  const clamped = L.creditDayWindow('2026-11-01', '2026-12-16', 99, points)
  assert.equal(clamped.page, 1)
  assert.equal(L.formatCreditNumber(1234.5), '1,234.5')
  assert.equal(L.formatCreditNumber(0.004), '0')
  const report = { range: '7', startDate: '2026-12-10', endDate: '2026-12-16', currency: 'credit', totalCreditUsed: 17, firstSnapshotAt: 1, accounts }
  const view = L.creditView(report, 1, 'a2', true)
  assert.equal(view.shown.length, 1)
  assert.equal(view.shown[0].id, 'a1')
  assert.equal(view.max, 15)
  assert.equal(view.points.get('2026-12-15').value, 10)
  const selected = L.creditView(report, 10, 'a2', true)
  assert.equal(selected.points.get('2026-12-16').value, 2)
  assert.equal(L.creditAccountShortLabel('abcdefghijklmnopqr', 'abcdefghijklmnopqr'), '…mnopqr')
})

test('axis helpers and short labels', () => {
  assert.equal(L.axisMax(0), 4)
  assert.equal(L.axisMax(100), 100)
  assert.equal(L.shortDate('2026-12-05'), '12/5')
  assert.equal(L.hourText('2026-12-16T05:00'), '05:00')
  assert.equal(L.hourText(''), '—')
})
