import test from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'

register('./ts-resolve-hook.mjs', import.meta.url)
const p = await import('../src/core/proxies.ts')

const baseItem = (overrides = {}) => ({
  id: 'px_1',
  name: '香港 HTTP',
  source: 'manual',
  enabled: true,
  protocol: 'http',
  host: '192.0.2.10',
  port: 8080,
  username: '',
  password: '',
  nonDirect: false,
  lastTest: null,
  resolved: null,
  resolveError: null,
  usedBy: [],
  usedByServices: [],
  ...overrides,
})

const draft = (overrides = {}) => ({
  ...p.emptyProxyDraft(),
  name: '测试出口',
  host: 'proxy.example',
  port: '8080',
  ...overrides,
})

test('normalizeProxyHost 与桌面 proxyHost 同口径', () => {
  assert.equal(p.normalizeProxyHost('  proxy.example  '), 'proxy.example')
  assert.equal(p.normalizeProxyHost('[2001:db8::1]'), '2001:db8::1')
  assert.equal(p.normalizeProxyHost('2001:db8::1'), '2001:db8::1')
  assert.throws(() => p.normalizeProxyHost('   '), /请填写代理主机地址/)
  assert.throws(() => p.normalizeProxyHost('http://proxy.example'), /不能包含协议、端口或路径/)
  assert.throws(() => p.normalizeProxyHost('proxy.example:8080'), /代理主机地址无效/)
  assert.throws(() => p.normalizeProxyHost('bad host'), /不能包含协议、端口或路径/)
})

test('proxyAddress 与 proxyItemAddress：优先 resolved，IPv6 加方括号', () => {
  assert.equal(p.proxyAddress({ protocol: 'socks5', host: '2001:db8::1', port: 1080 }), 'socks5://[2001:db8::1]:1080')
  assert.equal(
    p.proxyItemAddress(baseItem({ host: 'raw.example' })),
    'http://raw.example:8080',
  )
  assert.equal(
    p.proxyItemAddress(baseItem({
      host: 'raw.example',
      resolved: { protocol: 'socks5', host: '2001:db8::2', port: 1081, label: '出口' },
    })),
    'socks5://[2001:db8::2]:1081',
  )
  assert.equal(
    p.proxyItemAddress(baseItem({ protocol: '', host: '', port: null, resolved: { label: '只读出口' } })),
    '只读出口',
  )
  assert.equal(p.proxyItemAddress(baseItem({ protocol: '', host: '', port: null })), '')
})

test('validateProxyDraft：合法草稿输出服务端要求的 payload 形状', () => {
  const result = p.validateProxyDraft(draft({
    name: '  香港出口  ',
    username: 'ignored',
    password: 'ignored',
    useAuth: false,
    nonDirect: true,
    enabled: false,
  }))
  assert.ok('payload' in result)
  assert.deepEqual(result.payload, {
    name: '香港出口',
    source: 'manual',
    protocol: 'http',
    host: 'proxy.example',
    port: 8080,
    username: '',
    password: '',
    enabled: false,
    nonDirect: true,
  })
  const auth = p.validateProxyDraft(draft({ useAuth: true, username: ' u ', password: 'p' }))
  assert.ok('payload' in auth)
  assert.equal(auth.payload.username, 'u')
  assert.equal(auth.payload.password, 'p')
})

test('validateProxyDraft：各字段错误分支', () => {
  const errorOf = value => {
    const result = p.validateProxyDraft(value)
    assert.ok('error' in result)
    return result.error
  }
  assert.equal(errorOf(draft({ name: '  ' })), '请填写代理名称')
  assert.equal(errorOf(draft({ name: '名'.repeat(61) })), '代理名称不能超过 60 个字符')
  assert.equal(errorOf(draft({ host: 'http://x' })), '代理主机只能填写域名或 IP 地址，不能包含协议、端口或路径')
  assert.equal(errorOf(draft({ host: '' })), '请填写代理主机地址')
  assert.equal(errorOf(draft({ port: '0' })), '代理端口必须是 1-65535 的整数')
  assert.equal(errorOf(draft({ port: '65536' })), '代理端口必须是 1-65535 的整数')
  assert.equal(errorOf(draft({ port: '80.5' })), '代理端口必须是 1-65535 的整数')
  assert.equal(errorOf(draft({ port: 'abc' })), '代理端口必须是 1-65535 的整数')
  assert.equal(
    errorOf(draft({ useAuth: true, password: 'x'.repeat(201) })),
    '代理账号和密码不能超过 200 个字符',
  )
  // SOCKS5：字节上限 255，与字符数无关
  assert.ok('payload' in p.validateProxyDraft(draft({ protocol: 'socks5', useAuth: true, username: '密'.repeat(85) })))
  assert.equal(
    errorOf(draft({ protocol: 'socks5', useAuth: true, username: '密'.repeat(86) })),
    'SOCKS5 用户名和密码不能超过 255 字节',
  )
})

test('buildProxyTestPayload：与保存校验一致并产出 {proxy} 形状', () => {
  const built = p.buildProxyTestPayload(draft({ useAuth: true, username: 'u', password: 'p', nonDirect: true }))
  assert.ok('proxy' in built)
  assert.deepEqual(built.proxy, {
    source: 'custom',
    protocol: 'http',
    host: 'proxy.example',
    port: 8080,
    username: 'u',
    password: 'p',
    nonDirect: true,
  })
  const failed = p.buildProxyTestPayload(draft({ name: '' }))
  assert.ok('error' in failed)
  assert.equal(failed.error, '请填写代理名称')
})

test('draftFromProxyItem / emptyProxyDraft 可往返', () => {
  const item = baseItem({
    name: '带认证',
    protocol: 'socks5',
    host: '10.0.0.2',
    port: 1080,
    username: 'u',
    password: 'p',
    nonDirect: true,
    enabled: false,
  })
  const fromItem = p.draftFromProxyItem(item)
  assert.deepEqual(fromItem, {
    name: '带认证',
    protocol: 'socks5',
    host: '10.0.0.2',
    port: '1080',
    username: 'u',
    password: 'p',
    useAuth: true,
    nonDirect: true,
    enabled: false,
  })
  const validated = p.validateProxyDraft(fromItem)
  assert.ok('payload' in validated)
  assert.equal(validated.payload.protocol, 'socks5')
  assert.equal(validated.payload.port, 1080)
  assert.equal(validated.payload.username, 'u')
  assert.equal(validated.payload.nonDirect, true)
  assert.equal(validated.payload.enabled, false)
  assert.equal(p.emptyProxyDraft().enabled, true)
  assert.equal(p.emptyProxyDraft().protocol, 'http')
})

test('状态、汇总与筛选', () => {
  const items = [
    baseItem({ id: 'a', name: '可用 A', lastTest: { success: true, at: 1000, ip: '1.1.1.1' } }),
    baseItem({ id: 'b', name: '失败 B', lastTest: { success: false, at: 2000, error: 'timeout' } }),
    baseItem({ id: 'c', name: '未测 C' }),
    baseItem({ id: 'd', name: '禁用 D', enabled: false, lastTest: { success: true, at: 3000 } }),
    baseItem({ id: 'e', name: '失效 E', resolveError: '端口不存在' }),
    baseItem({ id: 'f', name: '禁用失效 F', enabled: false, resolveError: '端口不存在' }),
  ]
  assert.deepEqual(items.map(p.proxyItemState), ['ok', 'fail', 'none', 'off', 'fail', 'off'])
  assert.deepEqual(p.proxyPoolSummary(items), { total: 6, active: 3, invalid: 1 })
  assert.equal(p.proxySummaryText({ total: 6, active: 3, invalid: 1 }), '已启用 3 个 · 1 个失效')
  assert.equal(p.proxySummaryText({ total: 2, active: 2, invalid: 0 }), '已启用 2 个')
  assert.deepEqual(p.proxyStatusCounts(items), { all: 6, ok: 1, fail: 2, none: 1, off: 2 })

  const byStatus = p.filterProxyItems(items, { keyword: '', protocol: 'all', status: 'fail' })
  assert.deepEqual(byStatus.map(i => i.id), ['b', 'e'])
  assert.deepEqual(
    p.filterProxyItems(items, { keyword: ' 失败 b ', protocol: 'all', status: 'all' }).map(i => i.id),
    ['b'],
  )
  assert.equal(
    p.filterProxyItems(items, { keyword: 'timeout', protocol: 'all', status: 'all' }).length,
    0,
  )
  assert.deepEqual(
    p.filterProxyItems(items, { keyword: '192.0.2.10', protocol: 'all', status: 'all' }).map(i => i.id),
    ['a', 'b', 'c', 'd', 'e', 'f'],
  )
  const socks = baseItem({ id: 's', name: 'SOCKS', protocol: 'http', resolved: { protocol: 'socks5', host: 'h', port: 1 } })
  assert.deepEqual(
    p.filterProxyItems([...items, socks], { keyword: '', protocol: 'socks5', status: 'all' }).map(i => i.id),
    ['s'],
  )
})

test('编辑/删除/启停判定与提示', () => {
  assert.equal(p.canEditProxyItem(baseItem({ source: 'manual' })), true)
  assert.equal(p.canEditProxyItem(baseItem({ source: 'clash' })), false)
  assert.equal(p.canRemoveProxyItem(baseItem({ source: 'manual' })), true)
  assert.equal(p.canRemoveProxyItem(baseItem({ source: 'clash' })), false)
  assert.equal(p.canRemoveProxyItem(baseItem({ source: 'clash', deletable: true })), true)
  assert.equal(p.canRemoveProxyItem(baseItem({ source: 'clash', deletable: false })), false)
  assert.equal(p.canToggleProxyItem(baseItem({ source: 'clash', sourceEnabled: false })), false)
  assert.equal(p.canToggleProxyItem(baseItem({ source: 'clash', sourceEnabled: true })), true)
  assert.equal(
    p.proxyToggleHint(baseItem({ source: 'clash', sourceEnabled: false })),
    '这条在 EasyClash 里是停用的，本页启用不生效 —— 到 EasyClash 里打开它',
  )
  assert.equal(p.proxyToggleHint(baseItem()), '')
  const split = p.splitRemovable([
    baseItem({ id: '1' }),
    baseItem({ id: '2', source: 'clash', deletable: false }),
    baseItem({ id: '3', source: 'clash', deletable: true }),
  ])
  assert.deepEqual(split.deletable.map(i => i.id), ['1', '3'])
  assert.equal(split.skipped, 1)
})

test('用量归属与文案', () => {
  const item = baseItem({
    usedBy: [
      { id: 'acc1', name: '账号一', provider: 'workbuddy', providerLabel: 'WorkBuddy', enabled: true },
      { id: 'acc2', name: '账号二', provider: 'zcode', enabled: false },
    ],
    usedByServices: ['update', 'update', 'other'],
  })
  assert.deepEqual(p.proxyServiceLabels(item), ['软件 / 插件更新'])
  assert.deepEqual(p.proxyServiceLabels(baseItem()), [])
  assert.equal(p.formatProxyUsageAccount(item.usedBy[0]), 'WorkBuddy · 账号一')
  assert.equal(p.formatProxyUsageAccount(item.usedBy[1]), 'zcode · 账号二')
  assert.equal(p.formatProxyUsageAccount({}), '')
  assert.equal(p.proxyUsageAccountSummary(item), 'WorkBuddy · 账号一、zcode · 账号二')
  assert.equal(p.proxyUsageHasAny(item), true)
  assert.equal(p.proxyUsageHasAny(baseItem()), false)
  assert.equal(p.proxyItemName(item), '香港 HTTP')
  assert.equal(p.proxyItemName(null), '')
  assert.equal(p.proxyItemName({ id: 'x', name: '' }), 'x')
  assert.equal(p.proxyProtocolLabel('socks5'), 'SOCKS5')
  assert.equal(p.proxyProtocolLabel('http'), 'HTTP')
  assert.equal(p.proxyProtocolLabel(''), 'HTTP')
})

test('durationText 与测试结果文案', () => {
  assert.equal(p.durationText(230), '230ms')
  assert.equal(p.durationText(2300), '2.3s')
  assert.equal(p.durationText('999'), '999ms')
  assert.equal(p.durationText(-1), '')
  assert.equal(p.durationText('x'), '')
  const ok = p.testResultMessage('香港出口', { success: true, ip: '203.0.113.5', durationMs: 2300 })
  assert.equal(ok.tone, 'success')
  assert.equal(ok.text, '✅ 「香港出口」出口可用　出口 IP 203.0.113.5　2.3s')
  const fail = p.testResultMessage('香港出口', { success: false, error: 'timeout' })
  assert.equal(fail.tone, 'danger')
  assert.equal(fail.text, '❌ 「香港出口」timeout')
  const fallback = p.testResultMessage('香港出口', { success: false })
  assert.equal(fallback.text, '❌ 「香港出口」连接失败')
  assert.equal(p.batchTestSummary(2, 1, 3).text, '批量测试完成：2 个可用、1 个失败（共 3 个）')
  assert.equal(p.batchTestSummary(2, 1, 3).tone, 'danger')
  assert.deepEqual(p.batchTestSummary(3, 0, 3), {
    tone: 'success',
    text: '✅ 批量测试完成：3 个可用（共 3 个）',
  })
})

test('同步、删除与批量导入的结果文案', () => {
  assert.deepEqual(p.syncResultMessage({ changes: 3 }), { tone: 'success', text: '✅ 已同步 EasyClash 出口（3 项变更）' })
  assert.deepEqual(p.syncResultMessage({ changes: 0 }), { tone: 'info', text: '已是最新，没有需要同步的变更' })
  assert.deepEqual(p.syncResultMessage({ syncError: '未安装' }), { tone: 'danger', text: '没能同步：未安装' })

  assert.equal(p.removeResultMessage('A', { removed: 'A' }), '已删除「A」')
  assert.equal(
    p.removeResultMessage('A', { removed: 'A', updateProxyReset: true }),
    '已删除「A」，更新出网线路已恢复为默认线路',
  )
  assert.equal(
    p.removeResultMessage('A', { removed: 'A', updateProxyReset: true, updateProxyResetSaved: false }),
    '已删除「A」；更新出网线路已切回默认线路，但写入磁盘失败',
  )

  const report = p.batchImportReport({ added: [{ index: 0, id: 'px_1' }], duplicates: [1], errors: [{ index: 2, error: 'bad' }] })
  assert.equal(report.added.length, 1)
  assert.deepEqual(p.batchImportReport(undefined), { added: [], duplicates: [], errors: [] })
  assert.deepEqual(p.batchAddSummary(report), {
    tone: 'danger',
    text: '批量添加完成：新增 1 条，重复 1 条，失败 1 条',
  })
  assert.equal(
    p.batchAddSummary({ added: [{ index: 0, id: 'x' }], duplicates: [], errors: [] }).tone,
    'success',
  )
})

test('validateProxyTestUrl：http/https 校验与长度上限', () => {
  assert.deepEqual(p.validateProxyTestUrl('   '), { value: '' })
  assert.deepEqual(p.validateProxyTestUrl(' https://www.google.com/generate_204 '), {
    value: 'https://www.google.com/generate_204',
  })
  assert.deepEqual(p.validateProxyTestUrl('http://127.0.0.1:8080/ping'), { value: 'http://127.0.0.1:8080/ping' })
  assert.deepEqual(p.validateProxyTestUrl('ftp://example.com'), { error: '测试网址要以 http:// 或 https:// 开头' })
  assert.deepEqual(p.validateProxyTestUrl('example.com'), { error: '测试网址要以 http:// 或 https:// 开头' })
  assert.deepEqual(p.validateProxyTestUrl('http://'), { error: '测试网址无效' })
  assert.deepEqual(p.validateProxyTestUrl(`https://example.com/${'a'.repeat(2048)}`), { error: '测试网址过长' })
})

test('parseProxyList：单行解析、备注、认证、IPv6、旧格式、重复与错误行', () => {
  const input = [
    '192.0.2.1:8080',
    '192.0.2.1:8080',
    'http://user:pass@proxy.example:3128{公司出口}',
    'socks5://u%40x:p%3A1@[2001:db8::1]:1080',
    '192.0.2.2:8080:legacyUser:legacyPass',
    'https://example.com:443',
    'not a proxy',
    'ftp://bad.example:21',
    '',
  ].join('\n')
  const result = p.parseProxyList(input, true, [])
  assert.equal(result.items.length, 4)
  assert.equal(result.duplicates, 1)
  assert.deepEqual(result.issues.map(i => i.line), [6, 7, 8])
  assert.equal(result.remaining.split('\n').length, 3)

  assert.deepEqual(result.items[0], {
    name: 'http://192.0.2.1:8080',
    protocol: 'http',
    host: '192.0.2.1',
    port: 8080,
    username: '',
    password: '',
    nonDirect: true,
    enabled: true,
  })
  const named = result.items[1]
  assert.equal(named.name, '公司出口')
  assert.equal(named.username, 'user')
  assert.equal(named.password, 'pass')
  assert.equal(named.host, 'proxy.example')
  assert.equal(named.port, 3128)
  const socks = result.items[2]
  assert.equal(socks.protocol, 'socks5')
  assert.equal(socks.host, '2001:db8::1')
  assert.equal(socks.username, 'u@x')
  assert.equal(socks.password, 'p:1')
  const legacy = result.items[3]
  assert.equal(legacy.host, '192.0.2.2')
  assert.equal(legacy.port, 8080)
  assert.equal(legacy.username, 'legacyUser')
  assert.equal(legacy.password, 'legacyPass')
  assert.equal(legacy.name, 'http://192.0.2.2:8080')

  assert.match(result.issues[0].error, /代理协议只支持 HTTP 或 SOCKS5/)
  assert.match(result.issues[1].error, /代理格式无效/)
  assert.match(result.issues[2].error, /代理协议只支持 HTTP 或 SOCKS5/)
})

test('parseProxyList：对已有代理去重与 500 条上限', () => {
  const existingDraft = {
    name: 'existing',
    protocol: 'http',
    host: '192.0.2.1',
    port: 8080,
    username: '',
    password: '',
    nonDirect: false,
    enabled: true,
  }
  const deduped = p.parseProxyList('192.0.2.1:8080', false, [existingDraft])
  assert.equal(deduped.items.length, 0)
  assert.equal(deduped.duplicates, 1)

  const existing = Array.from({ length: 499 }, (_, index) => ({
    ...existingDraft,
    host: `10.0.${Math.floor(index / 250)}.${index % 250}`,
  }))
  const limited = p.parseProxyList('192.0.2.10:8080\n192.0.2.11:8080', false, existing)
  assert.equal(limited.items.length, 1)
  assert.equal(limited.issues.length, 1)
  assert.equal(limited.issues[0].error, '每次最多添加 500 条代理')
  assert.equal(limited.remaining, '192.0.2.11:8080')
})

test('删除影响汇总：账号、服务线路与更新出网标记', () => {
  const target = [
    baseItem({
      id: 'a',
      usedBy: [{ id: 'acc1', name: '账号一' }, { id: 'acc2', name: '账号二' }],
      usedByServices: ['update'],
    }),
    baseItem({
      id: 'b',
      usedBy: [{ id: 'acc1', name: '账号一' }],
      usedByServices: [],
    }),
    baseItem({ id: 'c' }),
  ]
  const impact = p.proxyDeleteImpact(target)
  assert.equal(impact.accountCount, 3)
  assert.deepEqual(impact.accountNames, ['账号一', '账号二'])
  assert.equal(impact.usedItemCount, 2)
  assert.deepEqual(impact.services, ['软件 / 插件更新'])
  assert.equal(impact.usesUpdateService, true)
  const empty = p.proxyDeleteImpact([baseItem()])
  assert.equal(empty.usedItemCount, 0)
  assert.equal(empty.usesUpdateService, false)
})
