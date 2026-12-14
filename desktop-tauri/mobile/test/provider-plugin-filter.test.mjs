// 手机端提供商插件「来源筛选」单测。
//
// 跑法（Node ≥ 22.6 自带 TS 类型擦除，本工程 node 24 直接跑 .ts）：
//   npm --prefix desktop-tauri/mobile run test:unit
// 或：
//   node --test test/provider-plugin-filter.test.mjs
//
// 为什么是 .mjs 而不是 .ts：被测模块 `src/core/provider-plugin-filter.ts` 只有纯
// 数据判定（`import type` 会被类型擦除去掉，运行期不拉 React / client），所以测试
// 不需要被 tsc 与 vite 管到 —— 放在 `test/`（tsconfig 的 include 只有 src 与
// vite.config.ts），产物包里也不会混进测试代码。

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  countProviderSources,
  filterProviderPlugins,
  matchesProviderSourceFilter,
  providerSourceBucket,
} from '../src/core/provider-plugin-filter.ts'

/** 构造一条最小可用的目录条目（筛选只读 `id` / `source` 两个字段）。 */
function item(id, source) {
  return { id, source }
}

// 真实形状：官方 51 条（线上目录就是这个数）、社区 2 条、自定义源 2 条、
// 外加从 GitHub 仓库直接装的 1 条与手工放进来的 1 条（都归「自定义」桶）；
// Magpie 脚本插件是独立的一桶（桌面「Magpie 插件」栏同源，线上 539 条）。
const list = [
  ...Array.from({ length: 51 }, (_, index) => item(`official-${index}`, 'official')),
  item('community-a', 'community_wasm'),
  item('community-b', 'community_wasm'),
  ...Array.from({ length: 3 }, (_, index) => item(`magpie-${index}`, 'magpie')),
  item('custom-a', 'custom_source'),
  item('custom-b', 'custom_source'),
  item('github-a', 'github_repo'),
  item('local-a', 'local'),
]

test('provider_list_filters_by_source', async t => {
  await t.test('五个桶把每条插件恰好分到一处', () => {
    assert.equal(providerSourceBucket('official'), 'official')
    assert.equal(providerSourceBucket('community_wasm'), 'community')
    // Magpie 脚本插件单独一桶，不混进官方 / 社区 / 自定义
    assert.equal(providerSourceBucket('magpie'), 'magpie')
    assert.equal(providerSourceBucket('custom_source'), 'custom')
    // 从 GitHub 仓库装的、手工放进来的都不是官方 / 社区来源，归自定义
    assert.equal(providerSourceBucket('github_repo'), 'custom')
    assert.equal(providerSourceBucket('local'), 'custom')
  })

  await t.test('条数：全部 = 官方 + 社区 + Magpie + 自定义', () => {
    const counts = countProviderSources(list)
    assert.equal(counts.all, 60)
    assert.equal(counts.official, 51)
    assert.equal(counts.community, 2)
    assert.equal(counts.magpie, 3)
    assert.equal(counts.custom, 4)
    assert.equal(counts.official + counts.community + counts.magpie + counts.custom, counts.all)
  })

  await t.test('筛选：每个分段只留自己那一层的条目', () => {
    assert.equal(filterProviderPlugins(list, 'all').length, 60)
    const official = filterProviderPlugins(list, 'official')
    assert.equal(official.length, 51)
    assert.ok(official.every(entry => entry.source === 'official'))

    const community = filterProviderPlugins(list, 'community')
    assert.deepEqual(
      community.map(entry => entry.id),
      ['community-a', 'community-b'],
    )

    const magpie = filterProviderPlugins(list, 'magpie')
    assert.deepEqual(
      magpie.map(entry => entry.id),
      ['magpie-0', 'magpie-1', 'magpie-2'],
    )
    assert.ok(magpie.every(entry => entry.source === 'magpie'))

    const custom = filterProviderPlugins(list, 'custom')
    assert.deepEqual(
      custom.map(entry => entry.id),
      ['custom-a', 'custom-b', 'github-a', 'local-a'],
    )
  })

  await t.test('筛选保持原顺序，且不改动入参', () => {
    const before = list.map(entry => entry.id)
    const filtered = filterProviderPlugins(list, 'community')
    assert.deepEqual(filterProviderPlugins(list, 'all').map(entry => entry.id), before)
    // `all` 返回副本：界面拿到的是新数组，改它不会改到目录缓存
    assert.notEqual(filterProviderPlugins(list, 'all'), list)
    assert.deepEqual(filtered.map(entry => entry.id), ['community-a', 'community-b'])
  })

  await t.test('单条命中判定与分段一致（空态用它判「这一格真的没有」）', () => {
    assert.ok(matchesProviderSourceFilter(item('x', 'official'), 'all'))
    assert.ok(matchesProviderSourceFilter(item('x', 'official'), 'official'))
    assert.ok(!matchesProviderSourceFilter(item('x', 'official'), 'community'))
    assert.ok(!matchesProviderSourceFilter(item('x', 'official'), 'magpie'))
    assert.ok(!matchesProviderSourceFilter(item('x', 'official'), 'custom'))
    assert.ok(matchesProviderSourceFilter(item('x', 'magpie'), 'magpie'))
    assert.ok(!matchesProviderSourceFilter(item('x', 'magpie'), 'official'))
    assert.ok(matchesProviderSourceFilter(item('x', 'local'), 'custom'))
  })

  await t.test('空目录：五个桶都是 0，不会除零或返回 undefined', () => {
    assert.deepEqual(countProviderSources([]), { all: 0, official: 0, community: 0, magpie: 0, custom: 0 })
    assert.deepEqual(filterProviderPlugins([], 'official'), [])
    assert.deepEqual(filterProviderPlugins([], 'magpie'), [])
  })

  await t.test('只有官方时，社区 / Magpie / 自定义分段是空数组（对应各自的空态）', () => {
    const onlyOfficial = [item('a', 'official'), item('b', 'official')]
    assert.deepEqual(filterProviderPlugins(onlyOfficial, 'community'), [])
    assert.deepEqual(filterProviderPlugins(onlyOfficial, 'magpie'), [])
    assert.deepEqual(filterProviderPlugins(onlyOfficial, 'custom'), [])
    assert.equal(countProviderSources(onlyOfficial).community, 0)
    assert.equal(countProviderSources(onlyOfficial).magpie, 0)
  })

  await t.test('Magpie 大目录（模拟线上 539 条）分桶与恒等式', () => {
    const big = [
      ...Array.from({ length: 40 }, (_, index) => item(`o-${index}`, 'official')),
      ...Array.from({ length: 5 }, (_, index) => item(`c-${index}`, 'community_wasm')),
      ...Array.from({ length: 539 }, (_, index) => item(`m-${index}`, 'magpie')),
      item('x', 'local'),
    ]
    const counts = countProviderSources(big)
    assert.equal(counts.all, 585)
    assert.equal(counts.magpie, 539)
    assert.equal(counts.official + counts.community + counts.magpie + counts.custom, counts.all)
  })
})
