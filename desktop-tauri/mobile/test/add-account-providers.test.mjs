// 手机端「添加账号 → 选择提供商」下拉的数据层单测。
//
// 跑法（Node ≥ 22.6 自带 TS 类型擦除，本工程 node 24 直接跑 .ts）：
//   npm --prefix desktop-tauri/mobile run test:unit
// 或：
//   node --test test/add-account-providers.test.mjs
//
// 为什么是 .mjs 而不是 .ts：被测模块 `src/core/add-account-providers.ts` 只有纯
// 判据（`import type` 会被类型擦除去掉，运行期不拉 client / React），测试不需要
// 被 tsc 与 vite 管到 —— 放在 `test/`（tsconfig 的 include 只有 src 与
// vite.config.ts），产物包里也不会混进测试代码。

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  mergeProviderSummaries,
  resolveSelectedProvider,
  selectableProviders,
} from '../src/core/add-account-providers.ts'

/** 服务端 `/api/session` 的 `accounts.providers` 一条（形状见 core/api.ts）。 */
function summary(id, extra = {}) {
  return { id, label: id, count: 0, source: 'plugin', loginAvailable: true, ...extra }
}

test('add_account_providers', async t => {
  await t.test('装了插件、零账号时这家就能选到（用户报的那个故障）', () => {
    // 服务端在「已启用 + 宿主 ready」时给的就是这一条：count 0、source plugin。
    const list = [summary('claude-subscription', { source: 'builtin' }), summary('modelscope', {
      label: 'ModelScope 国内版',
      count: 0,
    })]
    const options = selectableProviders(list)
    assert.deepEqual(options.map(option => option.id), ['claude-subscription', 'modelscope'])
    const modelscope = options.find(option => option.id === 'modelscope')
    assert.equal(modelscope.label, 'ModelScope 国内版')
    assert.equal(modelscope.source, 'plugin')
    assert.equal(modelscope.loginAvailable, true)
  })

  await t.test('宿主没 ready 的家不列（loginAvailable 为 false）', () => {
    const options = selectableProviders([
      summary('modelscope', { loginAvailable: false }),
      summary('modelscope-intl'),
    ])
    assert.deepEqual(options.map(option => option.id), ['modelscope-intl'])
  })

  await t.test('缺 id 的条目直接跳过，同一 id 只留一条', () => {
    const options = selectableProviders([
      { label: '没有 id 的兜底项' },
      summary('modelscope'),
      summary('modelscope', { label: '重复的一条' }),
    ])
    assert.deepEqual(options.map(option => option.id), ['modelscope'])
    assert.equal(options[0].label, 'modelscope')
  })

  await t.test('空 / 缺省输入返回空数组（不崩、不返回 undefined）', () => {
    assert.deepEqual(selectableProviders(undefined), [])
    assert.deepEqual(selectableProviders(null), [])
    assert.deepEqual(selectableProviders([]), [])
  })

  await t.test('合并：现拉那一份覆盖首屏那一份，首屏独有的家仍然保留', () => {
    const base = [
      summary('claude-subscription', { source: 'builtin' }),
      summary('modelscope', { label: 'ModelScope 国内版', loginAvailable: false }),
    ]
    // 现拉读到的是「插件已 ready、账号数变 1」：同名 id 的 loginAvailable 必须翻过来。
    const live = [summary('modelscope', { label: 'ModelScope 国内版', count: 1, loginAvailable: true })]
    const options = selectableProviders(mergeProviderSummaries(base, live))
    assert.deepEqual(options.map(option => option.id), ['claude-subscription', 'modelscope'])
    assert.equal(options[1].loginAvailable, true)
  })

  await t.test('合并：现拉失败（undefined）时退回首屏那一份', () => {
    const base = [summary('claude-subscription', { source: 'builtin' })]
    assert.deepEqual(
      mergeProviderSummaries(base, undefined).map(item => item.id),
      ['claude-subscription'],
    )
  })

  await t.test('合并：现拉那一份没给 label 时保留首屏已有的名字', () => {
    const base = [summary('modelscope', { label: 'ModelScope 国内版' })]
    const live = [{ id: 'modelscope', count: 2 }]
    const [item] = mergeProviderSummaries(base, live)
    assert.equal(item.label, 'ModelScope 国内版')
    assert.equal(item.count, 2)
  })

  await t.test('合并：同一 id 不会因为两份都出现而变成两行', () => {
    const merged = mergeProviderSummaries(
      [summary('modelscope')],
      [summary('modelscope')],
    )
    assert.equal(merged.length, 1)
  })

  await t.test('选中值不在列表里时回落到第一项（否则登录方式会打空）', () => {
    const options = selectableProviders([summary('modelscope'), summary('qoder')])
    assert.equal(resolveSelectedProvider(options, 'codebuddy'), 'modelscope')
    assert.equal(resolveSelectedProvider(options, 'qoder'), 'qoder')
  })

  await t.test('列表还没读到时保持当前选中值不动', () => {
    assert.equal(resolveSelectedProvider([], 'codebuddy'), 'codebuddy')
    assert.equal(resolveSelectedProvider([], ''), '')
  })

  await t.test('整条链路：首屏过旧 + 现拉已 ready = 下拉里能看到这家', () => {
    const sessionProviders = [summary('claude-subscription', { source: 'builtin' })]
    const liveProviders = [
      summary('claude-subscription', { source: 'builtin' }),
      summary('modelscope', { label: 'ModelScope 国内版' }),
    ]
    const options = selectableProviders(mergeProviderSummaries(sessionProviders, liveProviders))
    assert.ok(options.some(option => option.id === 'modelscope'), '插件提供商必须出现在下拉里')
    assert.equal(resolveSelectedProvider(options, 'codebuddy'), 'claude-subscription')
  })
})
