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
  providerSourceOf,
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

  await t.test('已安装：横跨各来源的状态筛选（不是第六个来源桶）', () => {
    const installedList = [
      { id: 'official-x', source: 'official', installed: true },
      { id: 'community-x', source: 'community_wasm', installed: false },
      { id: 'magpie-x', source: 'magpie', installed: true },
      { id: 'custom-x', source: 'custom_source', installed: true },
      { id: 'local-y', source: 'local', installed: undefined },
    ]
    assert.deepEqual(filterProviderPlugins(installedList, 'installed').map(entry => entry.id), [
      'official-x',
      'magpie-x',
      'custom-x',
    ])
    assert.ok(matchesProviderSourceFilter({ id: 'a', source: 'official', installed: true }, 'installed'))
    assert.ok(!matchesProviderSourceFilter({ id: 'b', source: 'official', installed: false }, 'installed'))
    // 来源桶恒等式不受影响：installed 不计入官方/社区/Magpie/自定义，只额外统计
    const counts = countProviderSources(installedList)
    assert.equal(counts.official + counts.community + counts.magpie + counts.custom, counts.all)
    assert.equal(counts.installed, 3)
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
    assert.deepEqual(countProviderSources([]), { all: 0, official: 0, community: 0, magpie: 0, custom: 0, installed: 0 })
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

// ── Magpie 桶口径回归（与桌面 `script::catalog::ecosystem_counts` 同口径）──────
// 桌面 Magpie 桶显示的是**全部生态条目**（`magpieTotal` 不按 kind 过滤），手机端
// `fromScriptRecommendation` 此前按 `kind === 'provider'` 过滤，而线上目录里大量
// 条目 kind 是 page / agent / middleware / tools（甚至缺省），导致手机 Magpie 恒 0。
// 这里用真实形状的 `Entry::public()` 条目断言：所有 kind 都进 Magpie 桶，恒等式成立。
import { register } from 'node:module'

// `src/core/provider-plugins.ts` 及其依赖链里有无扩展名导入（打包器习惯），
// 先挂解析钩子再动态导入；钩子只影响测试进程。
register('./ts-resolve-hook.mjs', import.meta.url)
const { fromScriptRecommendation } = await import('../src/core/provider-plugins.ts')

/** 真实形状的目录条目（`Entry::public()` 字段子集，够 fromScriptRecommendation 判定）。 */
function registryEntry(overrides) {
  return {
    name: 'some-script',
    label: 'Some Script',
    version: '1.2.3',
    providers: [],
    source: 'github:acme/some-script',
    selector: '',
    publisher: 'third-party',
    magpieOfficial: false,
    magpieRecommended: false,
    summary: { 'zh-CN': '一个脚本' },
    repository: 'acme/some-script',
    repositoryUrl: '',
    stars: 0,
    downloads: 0,
    kind: undefined,
    installable: true,
    unavailableReason: '',
    providerVerified: false,
    ...overrides,
  }
}

test('fromScriptRecommendation_keeps_whole_ecosystem', async t => {
  const kinds = [
    ['none', undefined],
    ['page', 'page'],
    ['agent', 'agent'],
    ['middleware', 'middleware'],
    ['tools', 'tools'],
  ]
  for (const [tag, kind] of kinds) {
    await t.test(`kind=${tag} 的目录条目进 Magpie 桶`, () => {
      const item = fromScriptRecommendation(registryEntry({
        name: `entry-${tag}`,
        source: `github:acme/entry-${tag}`,
        kind,
      }))
      assert.ok(item, `kind=${tag} 不该被丢掉`)
      assert.equal(item.source, 'magpie')
      assert.equal(item.id, `magpie:github:acme/entry-${tag}`)
    })
  }

  await t.test('官方验证条目保留 providerVerified 角标', () => {
    const item = fromScriptRecommendation(registryEntry({ providerVerified: true }))
    assert.equal(item.verified, true)
  })

  await t.test('installable=false 的条目进桶但标不可安装', () => {
    const item = fromScriptRecommendation(registryEntry({
      name: 'broken',
      installable: false,
      unavailableReason: 'unsupported',
    }))
    assert.ok(item)
    assert.equal(item.error, true)
    assert.equal(item.unavailableReason, 'unsupported')
  })

  await t.test('全部生态条目进 Magpie 桶：恒等式成立', () => {
    const kinds = [undefined, 'provider', 'page', 'agent', 'middleware', 'tools']
    const list = kinds.flatMap((kind, index) => {
      const item = fromScriptRecommendation(registryEntry({ name: `entry-${index}`, kind }))
      return item ? [item] : []
    })
    assert.equal(list.length, kinds.length)
    const counts = countProviderSources(list)
    assert.equal(counts.all, kinds.length)
    assert.equal(counts.magpie, kinds.length)
    assert.equal(counts.official, 0)
    assert.equal(counts.community, 0)
    assert.equal(counts.custom, 0)
    assert.equal(counts.official + counts.community + counts.magpie + counts.custom, counts.all)
  })

  await t.test('无法取名的条目仍被丢（没有 source 也没有 name）', () => {
    assert.equal(fromScriptRecommendation(registryEntry({ name: '', source: '' })), null)
  })
})

test('custom_source_entries_merged_into_catalog_keep_custom_bucket', () => {
  const entries = [
    { id: 'a', name: 'A', source: 'official', sourceKind: 'custom_source', sourceId: 's1', sourceName: '群内源' },
    { id: 'b', name: 'B', source: 'official', sourceKind: 'custom_source', sourceId: 's1', sourceName: '群内源' },
    { id: 'c', name: 'C', source: 'official', sourceKind: 'custom_source', sourceId: 's1', sourceName: '群内源' },
    { id: 'd', name: 'D', source: 'official', sourceKind: 'custom_source', sourceId: 's1', sourceName: '群内源' },
    { id: 'e', name: 'E', source: 'official', sourceKind: '' },
    { id: 'f', name: 'F', source: 'community_wasm' },
    { id: 'g', name: 'G', source: 'magpie' },
  ]
  const counts = countProviderSources(entries)
  assert.equal(counts.custom, 4)
  assert.equal(counts.official, 1)
  assert.equal(counts.all, entries.length)
  assert.equal(counts.official + counts.community + counts.magpie + counts.custom, entries.length)
  const custom = filterProviderPlugins(entries, 'custom')
  assert.deepEqual(custom.map(x => x.id), ['a', 'b', 'c', 'd'])
  assert.equal(providerSourceOf({ source: 'official', sourceKind: 'custom_source' }), 'custom_source')
  assert.equal(providerSourceOf({ source: 'official', sourceId: 's1' }), 'custom_source')
  assert.equal(providerSourceOf({ source: 'official', sourceKind: '' }), 'official')
  assert.equal(providerSourceOf({ source: 'community_wasm' }), 'community_wasm')
})
