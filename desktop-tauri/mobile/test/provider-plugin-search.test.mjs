// 手机端提供商插件「搜索」单测。
//
// 跑法（Node ≥ 22.6 自带 TS 类型擦除，本工程 node 24 直接跑 .ts）：
//   npm --prefix desktop-tauri/mobile run test:unit
// 或：
//   node --test test/provider-plugin-search.test.mjs
//
// `provider-plugin-search.ts` 只有纯数据判定（`import type` 被类型擦除去掉），
// 但它运行时 import 了无扩展名的 `./provider-plugin-filter`，所以先挂解析钩子再动态导入。

import test from 'node:test'
import assert from 'node:assert/strict'

import { register } from 'node:module'

register('./ts-resolve-hook.mjs', import.meta.url)
const {
  countSearchMatchesEverywhere,
  matchesProviderSearch,
  normalizeProviderSearchQuery,
  providerPluginSearchText,
  searchProviderPlugins,
} = await import('../src/core/provider-plugin-search.ts')

/** 构造一条 `ProviderPlugin` 最小形状（搜索只看文本字段与 `source`）。 */
function plugin(overrides) {
  return {
    id: 'some-plugin',
    name: 'Some Plugin',
    version: '1.0.0',
    installMode: '',
    summary: '',
    source: 'official',
    sourceName: '',
    sourceId: '',
    installed: false,
    installedVersion: '',
    enabled: false,
    updateAvailable: false,
    latestVersion: '',
    verified: false,
    icon: '',
    category: '',
    homepage: '',
    repository: '',
    notes: '',
    prerelease: false,
    error: false,
    reason: '',
    providers: [],
    origins: [],
    protocol: 0,
    permissions: [],
    installedAt: 0,
    supportState: '',
    unavailableReason: '',
    publisher: '',
    installSource: '',
    installVersion: '',
    ...overrides,
  }
}

const officialA = plugin({
  id: 'agent2api-providers',
  name: 'Agent2API Providers',
  summary: '为网关扩展多家 AI 提供商，支持账号登录与导入',
  repository: 'https://github.com/hf805864818/Agent2Providers',
  category: 'agent',
  source: 'official',
  providers: [{ id: 'claude', label: 'Claude', enabled: true, loaded: true, overriddenBy: '' }],
})
const communityA = plugin({
  id: 'community-wave',
  name: 'Wave 社区包',
  summary: 'Community wasm plugin',
  source: 'community_wasm',
  sourceName: '',
})
const magpieA = plugin({
  id: 'magpie:github:acme/magpie-helper',
  name: 'Magpie Helper',
  summary: 'Magpie 脚本：自动签到',
  source: 'magpie',
  publisher: 'third-party',
  installSource: 'github:acme/magpie-helper',
  providers: [{ id: 'helper-provider', label: 'Helper 提供商', enabled: false, loaded: false, overriddenBy: '' }],
})
const magpieOfficial = plugin({
  id: 'magpie:github:acme/magpie-official',
  name: 'Magpie Official Pack',
  summary: '官方推荐脚本',
  source: 'magpie',
  publisher: 'official',
  installSource: 'github:acme/magpie-official',
})
const customA = plugin({
  id: 'custom-zed',
  name: 'Zed 自定义源包',
  summary: 'custom source plugin',
  source: 'custom_source',
  sourceName: 'My Private Registry',
  sourceId: 'reg-42',
})

const list = [officialA, communityA, magpieA, magpieOfficial, customA]

test('provider_search_normalize', async t => {
  await t.test('去首尾空白并转小写', () => {
    assert.equal(normalizeProviderSearchQuery('  Claude  '), 'claude')
    assert.equal(normalizeProviderSearchQuery('MAGPIE'), 'magpie')
    assert.equal(normalizeProviderSearchQuery('\tMagpie Helper\n'), 'magpie helper')
  })

  await t.test('空串 / 纯空白 / 非字符串都给空词', () => {
    assert.equal(normalizeProviderSearchQuery(''), '')
    assert.equal(normalizeProviderSearchQuery('   '), '')
    assert.equal(normalizeProviderSearchQuery(undefined), '')
    assert.equal(normalizeProviderSearchQuery(null), '')
  })

  await t.test('中文不改写（只小写化）', () => {
    assert.equal(normalizeProviderSearchQuery(' 签到 '), '签到')
  })
})

test('provider_search_fields', async t => {
  await t.test('搜索文本覆盖 id / 名称 / 摘要 / 仓库 / 提供商 / 来源名 / 分类 / Magpie 档位', () => {
    const text = providerPluginSearchText(officialA)
    for (const needle of ['agent2api-providers', 'agent2api providers', '为网关扩展多家 ai 提供商', 'github.com/hf805864818/agent2providers', 'claude', 'agent']) {
      assert.ok(text.includes(needle), `缺字段：${needle}`)
    }

    const customText = providerPluginSearchText(customA)
    assert.ok(customText.includes('my private registry'))
    assert.ok(customText.includes('reg-42'))

    const magpieText = providerPluginSearchText(magpieA)
    assert.ok(magpieText.includes('github:acme/magpie-helper'))
    assert.ok(magpieText.includes('third-party'))
    assert.ok(magpieText.includes('helper-provider'))
    assert.ok(magpieText.includes('helper 提供商'))
  })

  await t.test('任何字段缺失都不抛错（providers 为空 / 非字符串）', () => {
    const bare = plugin({ id: 'bare', name: '', summary: '', providers: [] })
    assert.doesNotThrow(() => providerPluginSearchText(bare))
    assert.equal(providerPluginSearchText(bare), 'bare')
  })

  await t.test('空词恒命中，非空词走 includes', () => {
    assert.ok(matchesProviderSearch(officialA, ''))
    assert.ok(matchesProviderSearch(officialA, 'claude'))
    assert.ok(matchesProviderSearch(officialA, 'CLAUDE'.toLowerCase()))
    assert.ok(!matchesProviderSearch(officialA, 'not-there'))
  })
})

test('provider_search_filter_and_coverage', async t => {
  await t.test('「全部」分段下搜索跨全部数据源（官方 / 社区 / Magpie / 自定义）', () => {
    assert.deepEqual(searchProviderPlugins(list, 'all', 'claude').map(p => p.id), ['agent2api-providers'])
    assert.deepEqual(searchProviderPlugins(list, 'all', 'wave 社区').map(p => p.id), ['community-wave'])
    assert.deepEqual(searchProviderPlugins(list, 'all', 'magpie helper').map(p => p.id), ['magpie:github:acme/magpie-helper'])
    assert.deepEqual(searchProviderPlugins(list, 'all', '官方推荐').map(p => p.id), ['magpie:github:acme/magpie-official'])
    assert.deepEqual(searchProviderPlugins(list, 'all', 'private registry').map(p => p.id), ['custom-zed'])
  })

  await t.test('来源分段 + 搜索词是 AND：只在当前分段内搜', () => {
    // 「claude」只在官方桶里有
    assert.deepEqual(searchProviderPlugins(list, 'official', 'claude').map(p => p.id), ['agent2api-providers'])
    assert.deepEqual(searchProviderPlugins(list, 'community', 'claude'), [])
    assert.deepEqual(searchProviderPlugins(list, 'magpie', 'claude'), [])
    assert.deepEqual(searchProviderPlugins(list, 'custom', 'claude'), [])
  })

  await t.test('空搜索等同于原有来源筛选（不改变分段行为）', () => {
    for (const filter of ['all', 'official', 'community', 'magpie', 'custom']) {
      assert.deepEqual(
        searchProviderPlugins(list, filter, '').map(p => p.id),
        searchProviderPlugins(list, filter, '   ').map(p => p.id),
      )
    }
    assert.equal(searchProviderPlugins(list, 'all', '').length, list.length)
    assert.equal(searchProviderPlugins(list, 'magpie', '').length, 2)
    assert.equal(searchProviderPlugins(list, 'custom', '').length, 1)
  })

  await t.test('搜索保持原顺序、不改动入参', () => {
    const before = list.map(p => p.id)
    const filtered = searchProviderPlugins(list, 'all', 'magpie')
    assert.deepEqual(filtered.map(p => p.id), ['magpie:github:acme/magpie-helper', 'magpie:github:acme/magpie-official'])
    assert.deepEqual(list.map(p => p.id), before)
    assert.notEqual(filtered, list)
  })

  await t.test('大小写不敏感（与桌面 toLocaleLowerCase 同口径）', () => {
    assert.equal(searchProviderPlugins(list, 'all', 'MAGPIE HELPER').length, 1)
    assert.equal(searchProviderPlugins(list, 'all', '  Wave  ').length, 1)
  })

  await t.test('无命中给空数组；跨全部计数只数搜索词命中（不受当前分段影响）', () => {
    assert.deepEqual(searchProviderPlugins(list, 'all', 'zzz-no-such'), [])
    // 'claude' 在社区桶里搜不到，但全量有 1 条命中 → 空态可给「查看全部」
    assert.equal(searchProviderPlugins(list, 'community', 'claude').length, 0)
    assert.equal(countSearchMatchesEverywhere(list, 'claude'), 1)
    assert.equal(countSearchMatchesEverywhere(list, 'magpie'), 2)
    assert.equal(countSearchMatchesEverywhere(list, '   '), list.length)
    assert.equal(countSearchMatchesEverywhere(list, 'zzz-no-such'), 0)
  })
})
