// 手机端插件详情 / 启动异常 / 诊断信息 / 脚本信任确认 / 重试接口的纯逻辑与请求形状单测。
//
// 覆盖本轮新增：
//   · normalizePluginStartup + startupFailures：只把 failed / timeout 列为启动异常；
//   · normalizePluginDiagnostics / formatPluginDiagnosticsText / countHiddenMissingAccounts：
//     读取 /api/plugins?scope=installed 的 pluginsDir / target / protocol / scripts.runtime / operation；
//   · mergeProviderPlugins：Magpie 已装包的 publisher（magpieOfficial / magpieRecommended）、
//     notes、origins、providers 与 needsScriptTrustConfirm 判定；
//   · reloadProviderPlugin / reloadScriptPlugin / setScriptProviderEnabled 的真实请求路径与 body；
//   · fetchProviderCatalogSnapshot 顺带解析 startup 与 missingAccounts。
import test from 'node:test'
import assert from 'node:assert/strict'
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
const {
  normalizePluginStartup,
  startupFailures,
  normalizePluginDiagnostics,
  formatPluginDiagnosticsText,
  describeScriptOperation,
  countHiddenMissingAccounts,
} = await import('../src/core/plugins-diagnostics.ts')
const {
  mergeProviderPlugins,
  needsScriptTrustConfirm,
  reloadProviderPlugin,
  reloadScriptPlugin,
  setScriptProviderEnabled,
  fetchProviderCatalogSnapshot,
} = await import('../src/core/provider-plugins.ts')

const jsonResponse = (status, body) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })

async function withFetch(handler, run) {
  const original = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init, body: init?.body ? JSON.parse(String(init.body)) : null })
    return handler(String(url), init)
  }
  try {
    return await run(calls)
  } finally {
    globalThis.fetch = original
  }
}

const status = (phase, overrides = {}) => ({
  phase,
  attempt: 1,
  startedAt: 100,
  updatedAt: 200,
  finishedAt: phase === 'ready' ? 200 : null,
  deadlineAt: null,
  error: null,
  previousError: null,
  steps: [],
  ...overrides,
})

test('startupFailures 只列出 failed / timeout 并保留脚本标记与错误摘要', () => {
  const snapshot = normalizePluginStartup({
    bootId: 'boot-1',
    revision: 'r1',
    availabilityRevision: 'a1',
    pending: false,
    error: null,
    now: 500,
    packs: [
      { id: 'pack-good', name: '正常包', script: false, startup: status('ready') },
      {
        id: 'pack-bad',
        name: '坏掉的包',
        script: false,
        startup: status('failed', { error: 'wasm 初始化失败' }),
      },
      {
        id: 'script-timeout',
        name: '超时脚本',
        script: true,
        startup: status('timeout', { previousError: '上次错误' }),
      },
      { id: 'pack-disabled', name: '停用包', script: false, startup: status('disabled') },
    ],
    providers: {
      'p-good': {
        id: 'p-good',
        label: '正常提供商',
        packId: 'pack-good',
        packEnabled: true,
        enabled: true,
        available: true,
        startup: status('ready'),
      },
    },
    scriptOperation: null,
  })
  assert.ok(snapshot)
  assert.equal(snapshot.packs.length, 4)
  const failures = startupFailures(snapshot)
  assert.equal(failures.length, 2)
  assert.deepEqual(
    failures.map(item => [item.id, item.name, item.script, item.phase, item.error]),
    [
      ['pack-bad', '坏掉的包', false, 'failed', 'wasm 初始化失败'],
      ['script-timeout', '超时脚本', true, 'timeout', '上次错误'],
    ],
  )
  assert.deepEqual(startupFailures(null), [])
  assert.equal(normalizePluginStartup({ bootId: 'x' }), null)
})

test('normalizePluginDiagnostics / formatPluginDiagnosticsText 覆盖目录、平台、协议与脚本运行态', () => {
  const raw = {
    pluginsDir: '/home/u/.agent2api/plugins',
    target: 'x86_64-unknown-linux-gnu',
    protocol: 3,
    hostError: '宿主尚未就绪',
    packs: [{ id: 'a' }, { id: 'b' }],
    hiddenAccounts: {
      providers: [
        { id: 'p1', reason: 'not_installed', count: 3 },
        { id: 'p2', reason: 'legacy_unsupported', count: 2 },
        { id: 'p3', reason: 'load_failed', count: 9 },
      ],
    },
    scripts: {
      runtime: {
        engine: 'bun',
        version: '1.2.3',
        path: '/opt/bun',
        installed: true,
        effectiveSource: 'managed',
      },
      operation: {
        active: true,
        action: 'install',
        stage: 'downloading',
        error: null,
        target: { name: '@magpie/foo' },
      },
      packages: [{ id: 's1' }],
      error: '',
    },
  }
  const diagnostics = normalizePluginDiagnostics(raw)
  assert.equal(diagnostics.pluginsDir, '/home/u/.agent2api/plugins')
  assert.equal(diagnostics.target, 'x86_64-unknown-linux-gnu')
  assert.equal(diagnostics.protocol, 3)
  assert.equal(diagnostics.installedPacks, 2)
  assert.equal(diagnostics.installedScripts, 1)
  assert.equal(diagnostics.scriptRuntime?.engine, 'bun')
  assert.equal(diagnostics.scriptRuntime?.path, '/opt/bun')
  assert.equal(diagnostics.scriptOperation?.active, true)
  assert.equal(describeScriptOperation(diagnostics.scriptOperation), '进行中 · install / downloading / @magpie/foo')
  assert.equal(describeScriptOperation(null), '无')
  const text = formatPluginDiagnosticsText(diagnostics)
  assert.match(text, /插件目录: \/home\/u\/\.agent2api\/plugins/)
  assert.match(text, /当前平台: x86_64-unknown-linux-gnu/)
  assert.match(text, /协议版本: 3/)
  assert.match(text, /脚本运行时: .*engine: bun/)
  assert.match(text, /脚本操作状态: 进行中/)
  assert.match(text, /宿主错误: 宿主尚未就绪/)
  assert.equal(countHiddenMissingAccounts(raw), 5)
})

test('Magpie 已装包解析 publisher / notes / origins / providers，并判定信任确认', () => {
  const store = {
    catalog: { plugins: [] },
    scripts: {
      recommendations: [
        {
          name: '@magpie-community/official-one',
          label: '官方脚本',
          version: '1.0.0',
          providers: ['official-provider'],
          source: '@magpie-community/official-one',
          publisher: 'official',
          summary: { 'zh-CN': '官方' },
          providerVerified: true,
        },
        {
          name: '@magpie-community/third-party-one',
          label: '第三方脚本',
          version: '1.0.0',
          providers: ['third-provider'],
          source: '@magpie-community/third-party-one',
          publisher: 'third-party',
          summary: { 'zh-CN': '社区' },
          providerVerified: true,
        },
      ],
    },
  }
  const installed = {
    packs: [],
    scripts: {
      packages: [
        {
          id: 'script-official',
          name: '@magpie-community/official-one',
          version: '1.0.0',
          displayName: '官方脚本',
          publisher: 'official',
          magpieOfficial: true,
          magpieRecommended: false,
          notes: '修复了登录问题',
          origins: ['https://api.example.com'],
          enabled: true,
          installedAt: 123,
          source: { kind: 'npm' },
          providers: [
            { id: 'official-provider', label: '官方提供商', enabled: true, loaded: true },
          ],
        },
        {
          id: 'script-third',
          name: '@magpie-community/third-party-one',
          version: '1.0.0',
          displayName: '第三方脚本',
          publisher: 'third-party',
          magpieOfficial: false,
          magpieRecommended: false,
          enabled: true,
          installedAt: 456,
          source: { kind: 'npm' },
          providers: [
            { id: 'third-provider', label: '三方提供商', enabled: false, loaded: false },
          ],
        },
        {
          id: 'script-recommended-dupe',
          // 服务端只给 magpieRecommended 标记、不给 publisher 字符串时也认成推荐档
          name: 'rec-by-flag',
          version: '2.0.0',
          magpieRecommended: true,
          enabled: false,
          source: { kind: 'github', repository: 'owner/repo' },
          providers: [],
        },
      ],
    },
  }
  const items = mergeProviderPlugins(store, installed)
  const official = items.find(item => item.name === '官方脚本')
  const third = items.find(item => item.name === '第三方脚本')
  assert.ok(official)
  assert.equal(official.publisher, 'official')
  assert.equal(official.notes, '修复了登录问题')
  assert.deepEqual(official.origins, ['https://api.example.com'])
  assert.deepEqual(official.providers, [
    { id: 'official-provider', label: '官方提供商', enabled: true, loaded: true, overriddenBy: '' },
  ])
  assert.equal(needsScriptTrustConfirm(official), false)
  assert.ok(third)
  assert.equal(third.publisher, 'third-party')
  // 第三方即便 providerVerified=true（verified=true）也必须二次确认
  assert.equal(third.verified, true)
  assert.equal(needsScriptTrustConfirm(third), true)
  assert.deepEqual(third.providers, [
    { id: 'third-provider', label: '三方提供商', enabled: false, loaded: false, overriddenBy: '' },
  ])
  const byFlag = items.find(item => item.name === 'rec-by-flag')
  assert.ok(byFlag)
  assert.equal(byFlag.publisher, 'recommended')
  assert.equal(needsScriptTrustConfirm(byFlag), false)
  // 非脚本（wasm）包不走脚本信任确认
  assert.equal(needsScriptTrustConfirm({ source: 'community_wasm', publisher: '' }), false)
})

test('重试与脚本单提供商启停走真实接口与正确 body', async () => {
  await withFetch(
    () => jsonResponse(200, { ok: true }),
    async calls => {
      await reloadProviderPlugin('pack-1')
      await setScriptProviderEnabled('script-1', 'prov-1', false)
      assert.deepEqual(calls[0].body, { id: 'pack-1' })
      assert.match(calls[0].url, /\/api\/plugins\/reload$/)
      assert.deepEqual(calls[1].body, {
        id: 'script-1',
        action: 'provider',
        provider: 'prov-1',
        enabled: false,
      })
      assert.match(calls[1].url, /\/api\/plugins\/scripts\/change$/)
    },
  )
  const operation = {
    operationId: 'op-reload',
    startedAt: 1,
    active: true,
    action: 'reload',
    stage: 'starting',
    error: null,
    target: { id: 'script-1' },
  }
  await withFetch(
    () => jsonResponse(200, { operation }),
    async calls => {
      const result = await reloadScriptPlugin('script-1')
      assert.deepEqual(calls[0].body, { id: 'script-1', action: 'reload' })
      assert.equal(result?.operationId, 'op-reload')
      assert.equal(result?.action, 'reload')
    },
  )
})

test('fetchProviderCatalogSnapshot 顺带解析 startup 失败项与 missingAccounts', async () => {
  const storePayload = { catalog: { plugins: [], checkedAt: 10 }, scripts: { recommendations: [] } }
  const installedPayload = {
    packs: [],
    updates: [],
    scripts: { runtime: { engine: 'bun', version: '1.0.0', installed: true }, packages: [] },
    startup: {
      bootId: 'boot-x',
      revision: 'r',
      availabilityRevision: 'a',
      pending: false,
      error: null,
      now: 1000,
      packs: [
        { id: 'bad-pack', name: '启动失败包', script: false, startup: status('failed', { error: 'boom' }) },
      ],
      providers: {},
    },
    hiddenAccounts: {
      providers: [
        { id: 'x', reason: 'not_installed', count: 4 },
        { id: 'y', reason: 'replaced_by_template', count: 10 },
      ],
    },
  }
  await withFetch(
    url => (url.includes('scope=installed') ? jsonResponse(200, installedPayload) : jsonResponse(200, storePayload)),
    async () => {
      const snapshot = await fetchProviderCatalogSnapshot()
      assert.equal(snapshot.missingAccounts, 4)
      assert.ok(snapshot.startup)
      const failures = startupFailures(snapshot.startup)
      assert.equal(failures.length, 1)
      assert.equal(failures[0].id, 'bad-pack')
      assert.equal(failures[0].error, 'boom')
    },
  )
})
