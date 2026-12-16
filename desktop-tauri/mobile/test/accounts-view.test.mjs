// 账号列表视图能力（N-05）纯逻辑单测。
// 跑法：node --test test/accounts-view.test.mjs（或 npm run test:unit）
import test from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'

register('./ts-resolve-hook.mjs', import.meta.url)

const {
  ACCOUNT_PAGE_SIZES,
  ACCOUNT_VIEW_STORAGE_KEY,
  DEFAULT_ACCOUNT_VIEW_PREFS,
  burnNumberText,
  dailyBurnChipText,
  groupAdjacentId,
  isAllPageSize,
  moveInGroupQueue,
  normalizeAccountViewPrefs,
  parseConnectionCounts,
  parseDailyBurnSnapshot,
  parseDailyBurnSummary,
  queryPageSizeOf,
  readAccountViewPrefs,
  saveAccountViewPrefs,
  swapInQueue,
  updateCollapsedGroup,
} = await import('../src/core/accounts-view.ts')
const {
  warmupBannerFromDetail,
  warmupBannerText,
  warmupBannerTone,
  warmupProgressOf,
} = await import('../src/core/accounts-warmup.ts')

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial))
  return {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    peek: key => map.get(key),
  }
}

test('归一化视图偏好：坏值回落默认，折叠组去重并转小写', () => {
  assert.deepEqual(normalizeAccountViewPrefs(null), DEFAULT_ACCOUNT_VIEW_PREFS)
  assert.deepEqual(normalizeAccountViewPrefs('bad'), DEFAULT_ACCOUNT_VIEW_PREFS)
  const normalized = normalizeAccountViewPrefs({
    pageSize: 'all',
    showConnections: false,
    showDailyBurn: 0,
    compact: 1,
    collapsedGroups: ['ZCode', 'zcode', ' workbuddy ', 42],
  })
  assert.equal(normalized.pageSize, 'all')
  assert.equal(normalized.showConnections, false)
  assert.equal(normalized.showDailyBurn, true)
  assert.equal(normalized.compact, false)
  assert.deepEqual(normalized.collapsedGroups, ['zcode', 'workbuddy'])
  assert.equal(normalizeAccountViewPrefs({ pageSize: 100 }).pageSize, 100)
  assert.equal(normalizeAccountViewPrefs({ pageSize: 999 }).pageSize, 50)
  assert.deepEqual(ACCOUNT_PAGE_SIZES, [50, 100, 'all'])
  assert.equal(queryPageSizeOf({ pageSize: 'all' }), 200)
  assert.equal(isAllPageSize({ pageSize: 'all' }), true)
  assert.equal(queryPageSizeOf({ pageSize: 100 }), 100)
})

test('视图偏好读写：损坏 JSON 回落默认', () => {
  const storage = memoryStorage()
  assert.deepEqual(readAccountViewPrefs(storage), DEFAULT_ACCOUNT_VIEW_PREFS)
  saveAccountViewPrefs({ ...DEFAULT_ACCOUNT_VIEW_PREFS, pageSize: 100, compact: true }, storage)
  const raw = storage.peek(ACCOUNT_VIEW_STORAGE_KEY)
  assert.ok(raw && raw.includes('"pageSize":100'))
  const loaded = readAccountViewPrefs(storage)
  assert.equal(loaded.pageSize, 100)
  assert.equal(loaded.compact, true)
  const broken = memoryStorage({ [ACCOUNT_VIEW_STORAGE_KEY]: '{not json' })
  assert.deepEqual(readAccountViewPrefs(broken), DEFAULT_ACCOUNT_VIEW_PREFS)
})

test('分组折叠：切换与去重', () => {
  assert.deepEqual(updateCollapsedGroup([], 'zcode'), ['zcode'])
  assert.deepEqual(updateCollapsedGroup(['zcode'], 'zcode'), [])
  assert.deepEqual(updateCollapsedGroup(['zcode'], 'ZCODE', true), ['zcode'])
  assert.deepEqual(updateCollapsedGroup(['zcode'], 'workbuddy', false), ['zcode'])
})

test('连接数解析：只保留正整数，支持 {counts} 与直接对象', () => {
  assert.deepEqual(
    parseConnectionCounts({ counts: { a: 2, b: '3', c: 0, d: -1, e: 'x' } }),
    { a: 2, b: 3 },
  )
  assert.deepEqual(parseConnectionCounts({ a: 1 }), { a: 1 })
  assert.deepEqual(parseConnectionCounts(null), {})
})

test('今日消耗解析：normal / sampling / 畸形样本', () => {
  const normal = parseDailyBurnSummary({
    status: 'normal',
    used: 12.5,
    added: 100,
    resets: 1,
    unit: '积分',
    firstAt: 1000,
    firstBalance: 50,
    currentAt: 2000,
    currentBalance: 37.5,
    samples: [
      { at: 1000, kind: 'first', balance: 50 },
      { at: 1500, kind: 'burn', delta: -12.5, balance: 37.5 },
      { at: 1600, kind: 'bogus', balance: 1 },
      { at: 0, kind: 'burn', balance: 1 },
    ],
  })
  assert.ok(normal)
  assert.equal(normal.status, 'normal')
  assert.equal(normal.used, 12.5)
  assert.equal(normal.samples.length, 2)
  assert.equal(normal.samples[1].delta, -12.5)
  const sampling = parseDailyBurnSummary({ status: 'sampling', used: -5, firstAt: 1000 })
  assert.ok(sampling)
  assert.equal(sampling.used, 0)
  assert.equal(parseDailyBurnSummary({ status: 'weird' }), null)
  assert.equal(parseDailyBurnSummary(null), null)

  const parsed = parseDailyBurnSnapshot({
    dailyBurn: { a: { status: 'normal', used: 3, unit: '积分' }, bad: { status: 'nope' } },
    dailyBurnRev: 7,
  })
  assert.equal(parsed.dailyBurnRev, 7)
  assert.deepEqual(Object.keys(parsed.dailyBurn), ['a'])
  assert.equal(parsed.dailyBurn.a.used, 3)
  assert.deepEqual(parseDailyBurnSnapshot(null), { dailyBurn: {}, dailyBurnRev: 0 })
})

test('今日消耗展示文案', () => {
  assert.equal(burnNumberText(12.345), '12.35')
  assert.equal(
    dailyBurnChipText({ status: 'sampling', used: 0, added: 0, resets: 0, unit: '积分', firstAt: 1, firstBalance: 1, currentAt: 1, currentBalance: 1, samples: [] }),
    '今日消耗 采样中',
  )
  assert.equal(
    dailyBurnChipText({ status: 'normal', used: 12.5, added: 0, resets: 0, unit: '积分', firstAt: 1, firstBalance: 1, currentAt: 1, currentBalance: 1, samples: [] }),
    '今日消耗 -12.5 积分',
  )
  assert.equal(
    dailyBurnChipText({ status: 'normal', used: 0, added: 0, resets: 0, unit: '', firstAt: 1, firstBalance: 1, currentAt: 1, currentBalance: 1, samples: [] }),
    '今日消耗 0',
  )
})

test('组内上下移排序：邻位定位 + 整队交换', () => {
  assert.equal(groupAdjacentId(['a', 'b', 'c'], 'a', 'up'), null)
  assert.equal(groupAdjacentId(['a', 'b', 'c'], 'a', 'down'), 'b')
  assert.equal(groupAdjacentId(['a', 'b', 'c'], 'c', 'down'), null)
  assert.equal(groupAdjacentId(['a', 'b', 'c'], 'missing', 'up'), null)
  assert.deepEqual(swapInQueue(['a', 'b', 'c'], 'a', 'b'), ['b', 'a', 'c'])
  assert.equal(swapInQueue(['a', 'b'], 'a', 'z'), null)
  // 完整队列 [x, a, b, y]，组内可见 [a, b]，b 上移 → 与 a 交换席位，x/y 不动
  assert.deepEqual(moveInGroupQueue(['x', 'a', 'b', 'y'], ['a', 'b'], 'b', 'up'), ['x', 'b', 'a', 'y'])
  assert.equal(moveInGroupQueue(['x', 'a', 'b', 'y'], ['a', 'b'], 'a', 'up'), null)
  // 筛选后组内可见只有 [a, c]，a 下移与 c 交换（跨过未显示的 b 也算合法排列）
  assert.deepEqual(moveInGroupQueue(['a', 'b', 'c'], ['a', 'c'], 'a', 'down'), ['c', 'b', 'a'])
})

test('预热横幅状态：进度、文案与色调', () => {
  const detail = {
    id: 'run1', taskId: 'accountWarmup', source: 'manual', retryOf: null,
    startedAt: 1000, finishedAt: null, durationMs: null, status: 'running',
    refreshed: 2, skipped: 1, failed: 1, total: 8, error: null, metadata: null, results: [],
  }
  const banner = warmupBannerFromDetail('run1', '账号预热', detail)
  assert.equal(banner.status, 'running')
  assert.equal(banner.error, undefined)
  assert.deepEqual(warmupProgressOf(banner), { completed: 4, total: 8, percent: 50 })
  assert.equal(warmupProgressOf({ refreshed: 0, skipped: 0, failed: 0, total: 0 }).percent, 0)
  assert.equal(warmupBannerTone(banner), 'running')
  assert.equal(warmupBannerText(banner), '账号预热：正在预热中（4/8），完成后将自动刷新余额…')
  const done = { ...banner, status: 'completed', failed: 0 }
  assert.equal(warmupBannerTone(done), 'done')
  assert.equal(warmupBannerText(done), '账号预热完成：成功 2 项，跳过 1，失败 0')
  assert.equal(warmupBannerTone({ ...done, failed: 1 }), 'failed')
  assert.equal(warmupBannerTone({ ...done, status: 'interrupted' }), 'failed')
  assert.equal(warmupBannerFromDetail('r2', 'x', { ...detail, error: 'boom' }).error, 'boom')
})
