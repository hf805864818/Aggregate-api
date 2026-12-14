// 两端共用的商店条目「可安装 / 未发布」判定单测（`ui-shared/plugins-installable.ts`）。
//
// 背景：官方目录（catalog.json）51 条 `version` 全为 null，服务端打
// `installMode: "latest_release"`（`plugin_host/catalog.rs::mark_unversioned_official`）。
// 桌面端旧判据 `Boolean(item.version)` 把 40 条官方提供商插件全部拦在商店列表外，
// 与手机端（`mobile/src/core/provider-plugins.ts::isInstallable`）口径漂移 ——
// 同一份数据，桌面显示「官方 0」，手机显示「官方 40」。两端现在共用这一份判据。
//
// 跑法：npm --prefix desktop-tauri/mobile run test:unit（node --test）

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  catalogEntryInstallable,
  catalogEntryUnpublished,
} from '../../ui-shared/plugins-installable.ts'

/** 线上官方目录的真实形状（2026-12 实测）：40 条 agent/web 全是无版本 + 有仓库。 */
function officialEntry(overrides = {}) {
  return {
    id: 'agent2api-wasm-commandcode',
    version: null,
    repository: 'Agent2Builder/agent2api-providers-releases',
    error: false,
    installMode: 'latest_release',
    ...overrides,
  }
}

test('catalog_entry_installability_matches_between_mobile_and_desktop', async t => {
  await t.test('官方无版本条目（latest_release + repository）可安装、不算未发布', () => {
    const entry = officialEntry()
    assert.equal(catalogEntryInstallable(entry), true)
    assert.equal(catalogEntryUnpublished(entry), false)
  })

  await t.test('有版本条目可安装；报错条目不可安装', () => {
    assert.equal(catalogEntryInstallable(officialEntry({ version: '0.1.2', installMode: null })), true)
    assert.equal(catalogEntryInstallable(officialEntry({ version: '0.1.2', error: true })), false)
  })

  await t.test('latest_release 但缺仓库 / 条目报错：不可安装、算未发布', () => {
    assert.equal(catalogEntryInstallable(officialEntry({ repository: null })), false)
    assert.equal(catalogEntryInstallable(officialEntry({ error: true })), false)
    assert.equal(catalogEntryUnpublished(officialEntry({ repository: null })), true)
  })

  await t.test('没有版本也没有 latest_release 标记：未发布（与旧判据一致的那一半）', () => {
    const entry = officialEntry({ installMode: null })
    assert.equal(catalogEntryInstallable(entry), false)
    assert.equal(catalogEntryUnpublished(entry), true)
  })

  await t.test('版本空串 / 空白按无版本处理', () => {
    assert.equal(catalogEntryInstallable(officialEntry({ version: '' })), true)
    assert.equal(catalogEntryInstallable(officialEntry({ version: '  ', installMode: null })), false)
  })

  await t.test('手机端官方计数口径（同构验证）：40 条 official 全部进列表、0 条未发布', () => {
    const catalog = Array.from({ length: 40 }, (_, index) =>
      officialEntry({ id: `official-${index}` }))
    assert.equal(catalog.filter(catalogEntryInstallable).length, 40)
    assert.equal(catalog.filter(catalogEntryUnpublished).length, 0)
  })
})
