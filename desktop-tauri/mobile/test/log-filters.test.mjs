// G-07 日志筛选（级别 / 关键字 / 时间范围）纯逻辑单测。
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  DEFAULT_LOG_FILTERS,
  activeLogFilterCount,
  buildLogQuery,
  clearLogQuery,
  hasServerLogFilters,
  isDayKey,
  normalizeLogFilters,
  resolveLogTimeRange,
} from '../src/core/log-filters.ts'

// 本地时区 2026-12-16 12:00:00
const NOW = new Date(2026, 11, 16, 12, 0, 0, 0).getTime()
const local = (y, m, d) => new Date(y, m - 1, d, 0, 0, 0, 0).getTime()

test('log_time_range_presets', async t => {
  await t.test('全部无边界', () => {
    assert.deepEqual(resolveLogTimeRange('all', '', '', NOW), {})
  })

  await t.test('今天 / 昨天按本地自然日', () => {
    assert.deepEqual(resolveLogTimeRange('today', '', '', NOW), { start: local(2026, 12, 16), end: local(2026, 12, 17) })
    assert.deepEqual(resolveLogTimeRange('yesterday', '', '', NOW), { start: local(2026, 12, 15), end: local(2026, 12, 16) })
  })

  await t.test('7 天 / 30 天含今天共 N 天', () => {
    assert.deepEqual(resolveLogTimeRange('7', '', '', NOW), { start: local(2026, 12, 10), end: local(2026, 12, 17) })
    assert.deepEqual(resolveLogTimeRange('30', '', '', NOW), { start: local(2026, 11, 17), end: local(2026, 12, 17) })
  })

  await t.test('本月从 1 号零点到明天零点', () => {
    assert.deepEqual(resolveLogTimeRange('month', '', '', NOW), { start: local(2026, 12, 1), end: local(2026, 12, 17) })
  })

  await t.test('自定义日期：结束日包含当天（end 为次日零点）', () => {
    assert.deepEqual(resolveLogTimeRange('custom', '2026-12-01', '2026-12-05', NOW), {
      start: local(2026, 12, 1), end: local(2026, 12, 6),
    })
  })

  await t.test('自定义非法 / 倒序区间按无边界处理', () => {
    assert.deepEqual(resolveLogTimeRange('custom', 'bad', '', NOW), {})
    assert.deepEqual(resolveLogTimeRange('custom', '2026-12-05', '2026-12-01', NOW), {})
    assert.equal(isDayKey('2026-02-30'), false)
    assert.equal(isDayKey('2026-12-16'), true)
  })
})

test('log_query_builder', async t => {
  await t.test('默认只带 limit，不带筛选参数', () => {
    assert.equal(buildLogQuery(DEFAULT_LOG_FILTERS, {}, NOW), 'limit=60')
    assert.equal(buildLogQuery(DEFAULT_LOG_FILTERS, { limit: 20, offset: 40 }, NOW), 'limit=20&offset=40')
  })

  await t.test('级别 / 关键字（去空白）/ 时间范围都写入查询', () => {
    const q = buildLogQuery({ level: 'warn', keyword: '  timeout  ', preset: 'today', customStart: '', customEnd: '' }, {}, NOW)
    const params = new URLSearchParams(q)
    assert.equal(params.get('limit'), '60')
    assert.equal(params.get('level'), 'warn')
    assert.equal(params.get('keyword'), 'timeout')
    assert.equal(params.get('start'), String(local(2026, 12, 16)))
    assert.equal(params.get('end'), String(local(2026, 12, 17)))
  })

  await t.test('level=all 不传', () => {
    const params = new URLSearchParams(buildLogQuery({ ...DEFAULT_LOG_FILTERS, level: 'all' }, {}, NOW))
    assert.equal(params.get('level'), null)
  })

  await t.test('activeLogFilterCount 统计生效维度', () => {
    assert.equal(activeLogFilterCount(DEFAULT_LOG_FILTERS), 0)
    assert.equal(activeLogFilterCount({ ...DEFAULT_LOG_FILTERS, level: 'error', keyword: 'x', preset: '7' }), 3)
  })

  await t.test('清空：无筛选带 all=1；有筛选携带同一过滤条件', () => {
    assert.equal(clearLogQuery(DEFAULT_LOG_FILTERS, NOW), 'all=1')
    assert.equal(hasServerLogFilters(DEFAULT_LOG_FILTERS, NOW), false)
    const filtered = { ...DEFAULT_LOG_FILTERS, keyword: 'abc', level: 'error' }
    assert.equal(hasServerLogFilters(filtered, NOW), true)
    const params = new URLSearchParams(clearLogQuery(filtered, NOW))
    assert.equal(params.get('all'), '1')
    assert.equal(params.get('keyword'), 'abc')
    assert.equal(params.get('level'), 'error')
  })

  await t.test('normalizeLogFilters 容忍坏数据', () => {
    assert.deepEqual(normalizeLogFilters(null), DEFAULT_LOG_FILTERS)
    assert.deepEqual(normalizeLogFilters({ level: 'debug', preset: 'x', customStart: 'bad', keyword: 1 }), DEFAULT_LOG_FILTERS)
    assert.deepEqual(normalizeLogFilters({ level: 'error', preset: 'custom', customStart: '2026-12-01', customEnd: '2026-12-02', keyword: 'k' }), {
      level: 'error', preset: 'custom', customStart: '2026-12-01', customEnd: '2026-12-02', keyword: 'k',
    })
  })
})
