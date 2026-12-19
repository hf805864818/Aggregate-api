// 手机端自检修复回归单测：
//   1. 未显示账号抽屉：只有 not_installed / legacy_unsupported 走「补全缺失插件」，
//      其余原因（停用 / 加载失败 / 加载中）保持走插件页；focusProvider 过滤为空不回落全部；
//   2. 缺失插件第三方 Magpie 脚本信任确认判定（结构化 publisher 字段）；
//   3. 单飞确认队列：新请求不覆盖旧 Promise，旧请求必然被结算；
//   4. 批量安装遇「未确认 / 后台仍在安装」错误带 code=unconfirmed 并暂停；
//   5. reloadProviderPlugin 返回 hostError；目录快照与原始 payload 一次请求取回；
//   6. 写动作互斥闸门、诊断文案 i18n 包裹与 TSX 接线契约。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { register } from 'node:module'

const storage = new Map()
globalThis.localStorage = {
  getItem: key => (storage.has(key) ? storage.get(key) : null),
  setItem: (key, value) => storage.set(key, String(value)),
  removeItem: key => storage.delete(key),
}
const win = {
  addEventListener() {},
  removeEventListener() {},
  dispatchEvent() {},
  location: { origin: 'http://127.0.0.1:3065', protocol: 'http:', host: '127.0.0.1:3065' },
}
globalThis.window = win
globalThis.location = win.location
globalThis.document = {
  hidden: false,
  addEventListener() {},
  documentElement: { style: { setProperty() {} }, dataset: {} },
  querySelectorAll: () => [],
  querySelector: () => null,
  body: { appendChild() {} },
}

register('./ts-resolve-hook.mjs', import.meta.url)

const { hiddenOpensMissing } = await import('../src/core/accounts-hidden.ts')
const {
  missingItemNeedsScriptTrust,
  missingPluginItems,
  pluginBatchItems,
  scopedMissingPlugins,
} = await import('../src/core/plugins-missing-model.ts')
const {
  installMissingPluginItem,
  isUnconfirmedMissingInstallError,
  missingInstallSettledError,
} = await import('../src/core/plugins-missing.ts')
const {
  fetchProviderCatalogSnapshotWithMissing,
  needsScriptTrustConfirm,
  providerMutationBlocked,
  reloadProviderPlugin,
} = await import('../src/core/provider-plugins.ts')
const { createConfirmQueue } = await import('../src/core/confirm-queue.ts')
const {
  describeScriptOperation,
  formatPluginDiagnosticsText,
  normalizePluginDiagnostics,
} = await import('../src/core/plugins-diagnostics.ts')

const t = (key, params) => {
  if (!params) return key
  return Object.entries(params).reduce((text, [k, v]) => text.split(`{${k}}`).join(String(v)), key)
}

const jsonResponse = (status, body) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })

async function withFetch(handler, run) {
  const original = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return handler(String(url), init)
  }
  try {
    return await run(calls)
  } finally {
    globalThis.fetch = original
  }
}

test('hidden account action routing: only missing reasons open missing sheet', () => {
  const cases = [
    ['not_installed', true],
    ['legacy_unsupported', true],
    ['pack_disabled', false],
    ['provider_disabled', false],
    ['load_failed', false],
    ['load_timeout', false],
    ['loading', false],
    ['not_loaded', false],
    ['replaced_by_template', false],
  ]
  for (const [reason, expected] of cases) {
    assert.equal(
      hiddenOpensMissing({ id: 'p', label: 'P', count: 1, reason }),
      expected,
      `reason=${reason}`,
    )
  }
})

test('scopedMissingPlugins: focus filter empty stays empty (no fallback to all)', () => {
  const req = (id, providers) => ({ key: `pack:${id}`, kind: 'pack', id, name: id, providers })
  const missing = {
    required: [req('a', ['prov-a']), req('b', ['prov-b'])],
    bindable: [
      { provider: { id: 'bind-a', label: 'A', count: 1, reason: 'not_installed' }, candidates: [] },
    ],
    unresolved: [{ id: 'stray', label: 'Stray', count: 2, reason: 'not_installed' }],
  }
  const a = scopedMissingPlugins(missing, 'prov-a')
  assert.deepEqual(a.required.map(item => item.id), ['a'])
  assert.equal(a.bindable.length, 0)
  assert.equal(a.unresolved.length, 0)
  const b = scopedMissingPlugins(missing, 'prov-b')
  assert.deepEqual(b.required.map(item => item.id), ['b'])
  const bind = scopedMissingPlugins(missing, 'bind-a')
  assert.equal(bind.bindable.length, 1)
  const stray = scopedMissingPlugins(missing, 'stray')
  assert.deepEqual(stray.unresolved.map(item => item.id), ['stray'])
  // 找不到对应提供商时保持空，不退回全部缺失项
  const none = scopedMissingPlugins(missing, 'no-such-provider')
  assert.deepEqual(none, { required: [], bindable: [], unresolved: [] })
  // 未指定 focusProvider：原样返回
  assert.equal(scopedMissingPlugins(missing, undefined), missing)
  assert.equal(scopedMissingPlugins(missing, '  '), missing)
})

test('script trust confirmation uses structured publisher field from batch items', () => {
  const payload = {
    packs: [],
    updates: [],
    operations: [],
    accountCounts: { 'p-official': 1, 'p-rec': 1, 'p-third': 1 },
    hiddenAccounts: {
      total: 3,
      providers: [
        { id: 'p-official', label: '官方', count: 1, reason: 'not_installed' },
        { id: 'p-rec', label: '推荐', count: 1, reason: 'not_installed' },
        { id: 'p-third', label: '三方', count: 1, reason: 'not_installed' },
      ],
    },
    catalog: { plugins: [] },
    scripts: {
      packages: [],
      updates: { updates: [] },
      operation: { active: false },
      identities: {},
      recommendations: [
        {
          name: '@scope/official',
          label: '官方脚本',
          version: '1.0.0',
          providers: ['p-official'],
          source: 'magpie:@scope/official',
          publisher: 'official',
        },
        {
          name: '@scope/rec',
          label: '推荐脚本',
          version: '1.0.0',
          providers: ['p-rec'],
          source: 'magpie:@scope/rec',
          magpieRecommended: true,
        },
        {
          name: '@scope/third',
          label: '三方脚本',
          version: '1.0.0',
          providers: ['p-third'],
          source: 'magpie:@scope/third',
        },
      ],
    },
  }
  const rows = pluginBatchItems(payload, t)
  const missing = missingPluginItems(payload, rows, t)
  const byProvider = Object.fromEntries(missing.required.map(item => [item.providers[0], item]))
  assert.equal(byProvider['p-official'].publisher, 'official')
  assert.equal(byProvider['p-rec'].publisher, 'recommended')
  assert.equal(byProvider['p-third'].publisher, 'third-party')
  assert.equal(missingItemNeedsScriptTrust(byProvider['p-official']), false)
  assert.equal(missingItemNeedsScriptTrust(byProvider['p-rec']), false)
  assert.equal(missingItemNeedsScriptTrust(byProvider['p-third']), true)
  // wasm 包不走脚本信任确认
  assert.equal(missingItemNeedsScriptTrust({ ...byProvider['p-third'], kind: 'pack' }), false)
  // 与 provider-plugins.needsScriptTrustConfirm 同口径
  for (const publisher of ['official', 'recommended', 'third-party', undefined]) {
    assert.equal(
      needsScriptTrustConfirm({ source: 'magpie', publisher }),
      publisher !== 'official' && publisher !== 'recommended',
    )
  }
  assert.equal(needsScriptTrustConfirm({ source: 'official', publisher: '' }), false)
})

test('missing install outcome errors carry codes and timeout/unknown are unconfirmed', async () => {
  assert.equal(missingInstallSettledError('done', ''), null)
  assert.deepEqual(missingInstallSettledError('failed', '磁盘满了'), {
    code: 'failed',
    message: '磁盘满了',
  })
  assert.deepEqual(missingInstallSettledError('failed', ''), {
    code: 'failed',
    message: '插件安装未完成',
  })
  for (const state of ['timeout', 'unknown']) {
    const outcome = missingInstallSettledError(state, '')
    assert.equal(outcome.code, 'unconfirmed')
    assert.match(outcome.message, /后台仍在安装/)
  }
  assert.equal(isUnconfirmedMissingInstallError({ code: 'unconfirmed', message: 'x' }), true)
  assert.equal(isUnconfirmedMissingInstallError(new Error('结果尚未确认，请刷新插件状态后再操作')), true)
  assert.equal(isUnconfirmedMissingInstallError(new Error('后台仍在安装，请稍后刷新列表确认')), true)
  assert.equal(isUnconfirmedMissingInstallError(new Error('Magpie 社区分发源没有这个插件')), false)
  assert.equal(isUnconfirmedMissingInstallError(null), false)

  // 真实路径：POST 返回不带 operation → 抛 code=unconfirmed
  const item = {
    key: 'script:x',
    kind: 'script',
    name: '第三方脚本',
    source: 'magpie:@scope/third',
    selector: '',
    providers: ['p'],
    installed: false,
    enabled: false,
    installable: true,
    updatable: false,
    enableable: false,
    active: false,
    accounts: 1,
    publisher: 'third-party',
  }
  await withFetch(
    () => jsonResponse(200, {}),
    async () => {
      let caught = null
      try {
        await installMissingPluginItem(item)
      } catch (error) {
        caught = error
      }
      assert.ok(caught)
      assert.equal(caught.code, 'unconfirmed')
      assert.equal(isUnconfirmedMissingInstallError(caught), true)
    },
  )
})

test('confirm queue: single-flight, old promise always settles, new resolves false', async () => {
  const queue = createConfirmQueue()
  const results = []
  assert.equal(queue.request('A', ok => results.push(['A', ok])), true)
  assert.equal(queue.current().options, 'A')
  // 第二次请求不覆盖旧的，直接 false
  assert.equal(queue.request('B', ok => results.push(['B', ok])), false)
  assert.deepEqual(results, [['B', false]])
  assert.equal(queue.current().options, 'A')
  assert.equal(queue.settle(true), true)
  assert.deepEqual(results, [['B', false], ['A', true]])
  assert.equal(queue.current(), null)
  assert.equal(queue.settle(false), false)
  // 卸载时 cancelAll 结算未决请求
  const second = []
  assert.equal(queue.request('C', ok => second.push(ok)), true)
  queue.cancelAll()
  assert.deepEqual(second, [false])
  assert.equal(queue.current(), null)
})

test('reloadProviderPlugin returns hostError; catalog snapshot reuses one raw pair', async () => {
  await withFetch(
    () => jsonResponse(200, { ok: true, hostError: 'wasm 实例初始化失败' }),
    async () => {
      const result = await reloadProviderPlugin('pack-1')
      assert.deepEqual(result, { hostError: 'wasm 实例初始化失败' })
    },
  )
  await withFetch(
    () => jsonResponse(200, { ok: true, hostError: null }),
    async () => {
      assert.deepEqual(await reloadProviderPlugin('pack-1'), { hostError: '' })
    },
  )
  await withFetch(
    () => jsonResponse(200, {}),
    async () => {
      assert.deepEqual(await reloadProviderPlugin('pack-1'), { hostError: '' })
    },
  )

  const storePayload = { catalog: { plugins: [], checkedAt: 42 }, scripts: { recommendations: [] } }
  const installedPayload = {
    packs: [],
    updates: [],
    scripts: { packages: [], operation: { active: false } },
    hiddenAccounts: { providers: [{ id: 'x', reason: 'not_installed', count: 2 }] },
  }
  await withFetch(
    url => (url.includes('scope=installed') ? jsonResponse(200, installedPayload) : jsonResponse(200, storePayload)),
    async calls => {
      const result = await fetchProviderCatalogSnapshotWithMissing()
      assert.equal(calls.length, 2)
      assert.equal(result.snapshot.missingAccounts, 2)
      assert.equal(result.snapshot.lastCheckedAt, 42)
      assert.deepEqual(result.store, storePayload)
      assert.deepEqual(result.installed, installedPayload)
      assert.deepEqual(result.snapshot.plugins, [])
    },
  )
})

test('provider mutation gate blocks when busy or bulkBusy', () => {
  assert.equal(providerMutationBlocked(null, false), false)
  assert.equal(providerMutationBlocked({ id: 'a', kind: 'install' }, false), true)
  assert.equal(providerMutationBlocked(null, true), true)
  assert.equal(providerMutationBlocked({ id: 'a', kind: 'update' }, true), true)
})

test('diagnostics copy is wrapped by i18n t()', () => {
  const diagnostics = normalizePluginDiagnostics({
    pluginsDir: '/plugins',
    target: 'wasm32',
    protocol: 2,
    hostError: 'host down',
    packs: [{ id: 'a' }],
    scripts: {
      packages: [{ id: 's' }],
      operation: { active: false, action: 'install', stage: 'done', target: { name: 'foo' } },
    },
  })
  assert.equal(describeScriptOperation(null), '无')
  assert.equal(describeScriptOperation(diagnostics.scriptOperation), '空闲 · install / done / foo')
  const originalDict = win.wbI18nDict
  win.wbI18nDict = {
    无: 'none',
    空闲: 'idle',
    '{state} · {head}': '{state} | {head}',
    '插件目录: {path}': 'pluginsDir: {path}',
  }
  try {
    assert.equal(describeScriptOperation(null), 'none')
    assert.equal(describeScriptOperation(diagnostics.scriptOperation), 'idle | install / done / foo')
    assert.match(formatPluginDiagnosticsText(diagnostics), /^pluginsDir: \/plugins/)
  } finally {
    win.wbI18nDict = originalDict
  }
})

test('TSX wiring contracts for review fixes', () => {
  const read = rel => readFileSync(new URL(rel, import.meta.url), 'utf8')
  const hiddenSheet = read('../src/views/AccountsHiddenSheet.tsx')
  assert.match(hiddenSheet, /hiddenOpensMissing\(item\)/)
  assert.match(hiddenSheet, /onOpenMissing && hiddenOpensMissing\(item\)/)

  const missingSheet = read('../src/views/PluginsMissingSheet.tsx')
  assert.match(missingSheet, /scopedMissingPlugins\(missing, focusProvider\)/)
  assert.match(missingSheet, /needsScriptTrustConfirm\(/)
  assert.match(missingSheet, /await confirm\(\{/)
  assert.match(missingSheet, /confirmDialog/)
  assert.match(missingSheet, /isUnconfirmedMissingInstallError\(error\)/)
  assert.match(missingSheet, /网络\/后台安装未确认，已暂停，刷新后可继续/)
  assert.match(missingSheet, /未找到与该提供商相关的缺失插件/)
  assert.doesNotMatch(missingSheet, /if \(required\.length \|\| bindable\.length \|\| unresolved\.length\)/)

  const providerSection = read('../src/views/ProviderPluginsSection.tsx')
  assert.match(providerSection, /fetchProviderCatalogSnapshotWithMissing/)
  assert.doesNotMatch(providerSection, /fetchMissingPluginsPayload/)
  assert.match(providerSection, /mergeMissingPluginsPayload\(installedRaw, storeRaw\)/)
  assert.match(providerSection, /result\.hostError/)
  assert.ok((providerSection.match(/providerMutationBlocked\(/g) || []).length >= 8)

  const storeSection = read('../src/views/PluginStoreSection.tsx')
  assert.match(storeSection, /loadControllerRef\.current\?\.abort\(\)/)
  assert.match(storeSection, /loadSeqRef/)

  const providerPlugins = read('../src/core/provider-plugins.ts')
  assert.match(providerPlugins, /export type ProviderReloadResult/)
  const loginHint = read('../src/core/login-browser-hint.ts')
  assert.doesNotMatch(loginHint, /DESKTOP_BROWSER_LOGIN_HINT_KEY/)
  assert.doesNotMatch(loginHint, /DESKTOP_BROWSER_LOGIN_SUFFIX_KEY/)
  assert.doesNotMatch(loginHint, /method\.type \|\| method\.kind/)
  assert.doesNotMatch(loginHint, /return kind === 'browser'/)
})
