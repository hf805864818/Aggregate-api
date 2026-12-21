// 设置页插件商店计数并集 + 登录方式降级判定 + 缺失插件计算的纯逻辑单测。
// 跑法：npm --prefix desktop-tauri/mobile run test:unit（node --test）
import test from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'

register('./ts-resolve-hook.mjs', import.meta.url)

const { mergePluginStoreCounts } = await import('../src/core/plugin-counts.ts')
const {
  formatLoginError,
  isDesktopBrowserLoginError,
  isDesktopBrowserLoginMethod,
  pickDefaultLoginMethodIndex,
  desktopBrowserLoginHint,
  desktopBrowserAutoSwitchHint,
} = await import('../src/core/login-browser-hint.ts')
const {
  aliasTargetOptions,
  missingAccountsTotal,
  missingPluginItems,
  pluginBatchItems,
  unresolvedProviderSummary,
} = await import('../src/core/plugins-missing-model.ts')

const t = (key, params) => {
  if (!params) return key
  return Object.entries(params).reduce((text, [k, v]) => text.split(`{${k}}`).join(String(v)), key)
}

test('plugin store counts union: legacy + provider by id without double counting', () => {
  const legacy = [
    { id: 'task-a', installed: true, updateAvailable: true },
    { id: 'shared', installed: true, updateAvailable: false },
    { id: 'task-b', installed: false, updateAvailable: false },
  ]
  const provider = [
    { id: 'magpie:gogoqingxiang', installed: true, updateAvailable: true },
    { id: 'agent2api-wasm-x', installed: true, updateAvailable: false },
    { id: 'shared', installed: false, updateAvailable: true },
    { id: 'store-only', installed: false, updateAvailable: false },
  ]
  const counts = mergePluginStoreCounts(legacy, provider)
  assert.equal(counts.installed, 4) // task-a, shared, magpie, wasm
  assert.equal(counts.updatable, 3) // task-a, magpie, shared(provider says updatable)
  assert.equal(counts.total, 6)
  assert.deepEqual(mergePluginStoreCounts([], []), { installed: 0, updatable: 0, total: 0 })
})

test('desktop browser login degradation: predicate, default pick, error suffix', () => {
  assert.equal(isDesktopBrowserLoginMethod({ type: 'oauth', browserMode: 'plugin' }), true)
  assert.equal(isDesktopBrowserLoginMethod({ type: 'oauth', desktopOnly: true }), true)
  // 纯 type/kind === 'browser' 不再是判据（死判据且未来可能误伤）
  assert.equal(isDesktopBrowserLoginMethod({ type: 'browser' }), false)
  assert.equal(isDesktopBrowserLoginMethod({ kind: 'browser' }), false)
  assert.equal(isDesktopBrowserLoginMethod({ type: 'oauth', browserMode: 'external' }), false)
  assert.equal(isDesktopBrowserLoginMethod({ type: 'oauth', browserMode: 'choice' }), false)
  assert.equal(isDesktopBrowserLoginMethod({ type: 'oauth', browserMode: 'none', desktopOnly: true }), false)
  assert.equal(isDesktopBrowserLoginMethod({ type: 'api', browserMode: 'none' }), false)

  const methods = [
    { label: '浏览器登录', type: 'oauth', browserMode: 'plugin' },
    { label: '网页令牌', type: 'api', browserMode: 'none' },
    { label: 'API Key', type: 'api', browserMode: 'none' },
  ]
  assert.equal(pickDefaultLoginMethodIndex(methods, false), 0)
  assert.equal(pickDefaultLoginMethodIndex(methods, true), 1)
  assert.equal(
    pickDefaultLoginMethodIndex([{ type: 'oauth', browserMode: 'plugin' }], true),
    0,
  )
  // OEM：内嵌引擎上优先选「带输入项（粘贴 Cookie / 令牌 / API Key）」的手机可用方式
  const kuku = [
    { label: '库库网页登录', type: 'oauth', browserMode: 'plugin' },
    { label: '粘贴 Cookie', type: 'oauth', prompts: [{ key: 'cookie' }] },
    { label: '导入凭据文件', type: 'oauth' },
  ]
  assert.equal(pickDefaultLoginMethodIndex(kuku, true), 1)
  assert.equal(pickDefaultLoginMethodIndex(kuku, false), 0)

  assert.equal(
    desktopBrowserAutoSwitchHint(t, '粘贴 Cookie'),
    '此方式需要电脑上的 Chrome / Edge，已自动切换到「粘贴 Cookie」',
  )
  const hint = desktopBrowserLoginHint(t)
  assert.equal(hint, '此方式需要电脑上的 Chrome / Edge；手机请改用「粘贴令牌 / 网页令牌」或「API Key」登录')

  const raw = '发起登录失败：未找到 Chrome 或 Edge，请设置 GOGOQINGXIANG_BROWSER 或使用网页令牌登录'
  assert.equal(isDesktopBrowserLoginError(raw), true)
  assert.equal(isDesktopBrowserLoginError('spawn chrome ENOENT'), true)
  assert.equal(isDesktopBrowserLoginError('spawn /bin/chrome not supported'), true)
  assert.equal(isDesktopBrowserLoginError('找不到 Chrome/Edge；请安装其中一个，或用 ASTUDIO_CHROME_PATH 指到可执行文件'), true)
  assert.equal(isDesktopBrowserLoginError('网络超时'), false)
  const formatted = formatLoginError(raw, t)
  assert.equal(
    formatted,
    `${raw}（手机端无法启动电脑浏览器：请改用该插件的「粘贴令牌 / 网页令牌」或「API Key」登录方式）`,
  )
  // 幂等：已带兜底后不再重复追加
  assert.equal(formatLoginError(formatted, t), formatted)
  assert.equal(formatLoginError('普通错误', t), '普通错误')
})

test('missing plugins: required pack / script recommendation / identities alias / unresolved', () => {
  const payload = {
    scope: 'installed',
    packs: [],
    updates: [],
    operations: [],
    accountCounts: { gogoqingxiang: 2, 'script-prov': 1, stray: 3 },
    hiddenAccounts: {
      total: 6,
      byProvider: { gogoqingxiang: 2, 'script-prov': 1, stray: 3 },
      providers: [
        { id: 'gogoqingxiang', label: '轻享AI', count: 2, reason: 'not_installed' },
        { id: 'script-prov', label: '脚本插件', count: 1, reason: 'not_installed' },
        { id: 'stray', label: '未知', count: 3, reason: 'not_installed' },
      ],
    },
    catalog: {
      plugins: [
        {
          id: 'agent2api-wasm-gogoqingxiang',
          name: '轻享AI',
          version: '1.2.0',
          description: '',
          platforms: [{ target: 'wasm32-unknown-unknown', size: 1024, url: '' }],
          providers: [{ id: 'gogoqingxiang', label: '轻享AI' }],
          sourceKind: 'official',
        },
      ],
    },
    scripts: {
      packages: [],
      updates: { updates: [] },
      operation: { active: false },
      identities: {},
      recommendations: [
        {
          name: '@scope/script-prov',
          label: '脚本测试',
          version: '0.3.0',
          providers: ['script-prov'],
          source: 'magpie:@scope/script-prov',
          selector: '0.3.0',
          kind: 'provider',
          providerVerified: true,
          installable: true,
          publisher: 'recommended',
        },
        {
          name: '@scope/unused',
          label: '未用',
          version: '1.0.0',
          providers: ['nobody'],
          source: 'magpie:@scope/unused',
          kind: 'provider',
          providerVerified: true,
          installable: true,
        },
      ],
    },
  }
  const rows = pluginBatchItems(payload, t)
  assert.equal(rows.filter(row => row.kind === 'pack').length, 1)
  assert.equal(rows.filter(row => row.kind === 'script').length, 2)
  const missing = missingPluginItems(payload, rows, t)
  assert.equal(missing.required.length, 2)
  const pack = missing.required.find(item => item.kind === 'pack')
  assert.equal(pack.id, 'agent2api-wasm-gogoqingxiang')
  assert.equal(pack.installable, true)
  assert.equal(pack.accounts, 2)
  assert.deepEqual(pack.providers, ['gogoqingxiang'])
  const script = missing.required.find(item => item.kind === 'script')
  assert.equal(script.source, 'magpie:@scope/script-prov')
  assert.equal(script.selector, '0.3.0')
  assert.equal(script.accounts, 1)
  assert.deepEqual(missing.unresolved.map(item => item.id), ['stray'])
  assert.equal(missingAccountsTotal(missing), 6)

  // 身份映射：已装脚本包 + aliases 指向隐藏账号 → 进入 bindable 而不是 unresolved
  const aliasPayload = {
    ...payload,
    packs: [],
    updates: [],
    operations: [],
    accountCounts: { 'old-provider-plugin': 4 },
    hiddenAccounts: {
      total: 4,
      byProvider: { 'old-provider-plugin': 4 },
      providers: [{ id: 'old-provider-plugin', label: '旧名', count: 4, reason: 'not_installed' }],
    },
    catalog: { plugins: [] },
    scripts: {
      packages: [
        {
          id: 'pkg-1',
          name: '@scope/renamed',
          version: '1.0.0',
          displayName: '改名插件',
          enabled: true,
          installedAt: 1,
          providers: [{ id: 'new-provider', label: '新名' }],
          providerAliases: { 'old-provider': 'new-provider' },
          source: { kind: 'magpie', file: 'x', integrity: 'y' },
        },
      ],
      updates: { updates: [] },
      operation: { active: false },
      identities: {
        'pkg-1': {
          name: '@scope/renamed',
          source: 'magpie:@scope/renamed',
          aliases: { 'old-provider': 'old-provider-plugin' },
        },
      },
      recommendations: [],
    },
  }
  const aliasRows = pluginBatchItems(aliasPayload, t)
  const aliasMissing = missingPluginItems(aliasPayload, aliasRows, t)
  assert.equal(aliasMissing.required.length, 0)
  assert.equal(aliasMissing.unresolved.length, 0)
  assert.equal(aliasMissing.bindable.length, 1)
  assert.equal(aliasMissing.bindable[0].provider.id, 'old-provider-plugin')
  assert.equal(aliasMissing.bindable[0].candidates[0].packageId, 'pkg-1')
  assert.equal(aliasMissing.bindable[0].candidates[0].original, 'old-provider')
  assert.equal(aliasMissing.bindable[0].candidates[0].current, 'new-provider')
})

test('alias target options: only installed plugins with providers, provider ids as values', () => {
  const payload = {
    packs: [
      {
        id: 'agent2api-wasm-phanthy',
        name: 'Phanthy',
        version: '1.0.0',
        providers: [{ id: 'phanthy', label: 'Phanthy' }],
        enabled: true,
        entryPresent: true,
        supportState: 'supported',
      },
      {
        id: 'agent2api-wasm-empty',
        name: '空插件',
        version: '1.0.0',
        providers: [],
        enabled: true,
        entryPresent: true,
        supportState: 'supported',
      },
    ],
    catalog: {
      plugins: [
        {
          id: 'agent2api-wasm-not-installed',
          name: '未装插件',
          version: '1.0.0',
          description: '',
          platforms: [{ target: 'wasm32-unknown-unknown', size: 1024, url: '' }],
          providers: [{ id: 'not-installed-prov', label: '未装' }],
          sourceKind: 'official',
        },
      ],
    },
    scripts: {
      packages: [
        {
          id: 'pkg-renamed',
          name: '@scope/renamed',
          version: '1.0.0',
          displayName: '改名插件',
          enabled: false,
          providers: [
            { id: 'new-provider', label: '新名' },
            { id: 'custom-local', label: '自定义' },
          ],
          providerAliases: { 'old-provider': 'new-provider' },
          source: { kind: 'magpie', file: 'x', integrity: 'y' },
        },
      ],
      updates: { updates: [] },
      operation: { active: false },
      identities: {},
      recommendations: [
        {
          name: '@scope/rec-only',
          label: '仅推荐',
          version: '1.0.0',
          providers: ['rec-provider'],
          source: 'magpie:@scope/rec-only',
          kind: 'provider',
          providerVerified: true,
          installable: true,
        },
      ],
    },
  }
  const rows = pluginBatchItems(payload, t)
  const options = aliasTargetOptions(rows)
  assert.deepEqual(options.map(option => option.value), ['phanthy', 'new-provider'])
  assert.deepEqual(options.map(option => option.label), ['Phanthy · phanthy', '改名插件 · new-provider'])
  assert.equal(options[0].packageId, 'agent2api-wasm-phanthy')
  assert.equal(options[1].packageId, 'pkg-renamed')
  assert.equal(options[1].pluginName, '改名插件')
  // 未安装的目录包 / 推荐项、空 providers 的已装包、custom- 前缀均不进入候选
  assert.equal(options.some(option => option.value === 'not-installed-prov'), false)
  assert.equal(options.some(option => option.value === 'rec-provider'), false)
  assert.equal(options.some(option => option.value.startsWith('custom-')), false)
  assert.deepEqual(aliasTargetOptions([]), [])
})

test('unresolved provider summary: extraction, label fallback, dedupe', () => {
  const payload = {
    packs: [],
    updates: [],
    operations: [],
    accountCounts: { 'phanthycode-plugin': 3 },
    hiddenAccounts: {
      total: 3,
      byProvider: { 'phanthycode-plugin': 3 },
      providers: [
        { id: 'phanthycode-plugin', label: 'Phanthy 旧版', count: 3, reason: 'not_installed' },
      ],
    },
    catalog: { plugins: [] },
    scripts: {
      packages: [],
      updates: { updates: [] },
      operation: { active: false },
      identities: {},
      recommendations: [],
    },
  }
  const rows = pluginBatchItems(payload, t)
  const missing = missingPluginItems(payload, rows, t)
  assert.deepEqual(unresolvedProviderSummary(missing), [
    { id: 'phanthycode-plugin', label: 'Phanthy 旧版', count: 3 },
  ])
  // 也接受 hiddenAccounts.providers 列表；label 缺省回落 id，重复 id 去重
  assert.deepEqual(
    unresolvedProviderSummary([
      { id: 'unknown-provider', count: 2 },
      { id: 'unknown-provider', label: '重复', count: 2 },
      { id: 'phanthycode-plugin', label: 'Phanthy 旧版', count: 5 },
    ]),
    [
      { id: 'unknown-provider', label: 'unknown-provider', count: 2 },
      { id: 'phanthycode-plugin', label: 'Phanthy 旧版', count: 5 },
    ],
  )
  assert.deepEqual(unresolvedProviderSummary(null), [])
})
