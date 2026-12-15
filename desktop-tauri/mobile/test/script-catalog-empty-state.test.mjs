// Magpie 脚本目录空态判定单测。
//
// 跑法（Node ≥ 22.6 自带 TS 类型擦除，本工程 node 24 直接跑 .ts）：
//   npm --prefix desktop-tauri/mobile run test:unit
// 或：
//   node --test test/script-catalog-empty-state.test.mjs
//
// 被测模块 `src/core/script-catalog-meta.ts` 是纯数据归一（不碰网络 / React），
// 放 `test/`（tsconfig 的 include 只有 src 与 vite.config.ts），产物包里不会混进
// 测试代码。回归场景：手机本机网关 Magpie 桶恒为 0 时，界面必须能区分
// 「正在拉取目录」与「拉取失败（点重试）」，依据就是这两个函数读出的字段。

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  readCatalogMeta,
  readScriptCatalogStatus,
} from '../src/core/script-catalog-meta.ts'

// `scope=store` 的真实形状（只保留被读的字段，其余照服务端缺省）。
function storeRaw({ officialCheckedAt = 0, communityCheckedAt = 0, script = {} } = {}) {
  return {
    catalog: officialCheckedAt ? { checkedAt: officialCheckedAt } : {},
    communityWasmCatalog: communityCheckedAt ? { checkedAt: communityCheckedAt } : {},
    scripts: { catalog: script },
  }
}

test('script_catalog_meta_reads_three_layers', async t => {
  await t.test('三层时间取最大值：Magpie 层也能把「上次刷新」顶起来', () => {
    const meta = readCatalogMeta(storeRaw({ officialCheckedAt: 1000, script: { marketCheckedAt: 5000 } }))
    assert.equal(meta.lastCheckedAt, 5000)
  })

  await t.test('Magpie 层刚拉成功、主目录还没拉过：lastCheckedAt 用 Magpie 的', () => {
    const meta = readCatalogMeta(storeRaw({ script: { marketCheckedAt: 725014 } }))
    assert.equal(meta.lastCheckedAt, 725014)
  })

  await t.test('任何一层在刷新 → checking 为真（空态显示「正在拉取目录」）', () => {
    assert.equal(readCatalogMeta(storeRaw({ script: { refreshing: true } })).checking, true)
    assert.equal(readCatalogMeta(storeRaw({ officialCheckedAt: 1, catalogChanged: false })).checking, false)
  })

  await t.test('Magpie 失败原因单独带出来（空态「拉取失败，点重试」的出处）', () => {
    const meta = readCatalogMeta(storeRaw({ script: { marketError: '官网社区插件目录格式无效' } }))
    assert.equal(meta.scriptCatalogError, '官网社区插件目录格式无效')
    assert.equal(readCatalogMeta(storeRaw()).scriptCatalogError, '')
  })

  await t.test('响应缺 scripts 层 / 整体不是对象：按「没有信息」处理，不崩', () => {
    assert.equal(readCatalogMeta({}).lastCheckedAt, 0)
    assert.equal(readCatalogMeta(null).checking, false)
    assert.equal(readCatalogMeta(undefined).scriptCatalogError, '')
  })
})

test('script_catalog_refresh_status_envelope', async t => {
  await t.test('status 信封（script/catalog/cache.rs::status）归一', () => {
    const status = readScriptCatalogStatus({
      refreshing: false,
      marketCheckedAt: 1797341464438,
      marketError: null,
      githubCheckedAt: 0,
    })
    assert.deepEqual(status, { refreshing: false, checkedAt: 1797341464438, error: '' })
  })

  await t.test('失败原因进 error；负数 / 非法时间归 0', () => {
    const status = readScriptCatalogStatus({ refreshing: true, marketCheckedAt: -5, marketError: '拉取超时' })
    assert.deepEqual(status, { refreshing: true, checkedAt: 0, error: '拉取超时' })
  })

  await t.test('接口整体失败（旧网关 404 等）→ null，不打断主目录刷新结果', () => {
    assert.equal(readScriptCatalogStatus(null), null)
    assert.equal(readScriptCatalogStatus('not-an-object'), null)
    assert.equal(readScriptCatalogStatus(undefined), null)
  })
})
