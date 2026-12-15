// G-18 网关 Key → CC Switch 导入链接纯逻辑单测。
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  CC_SWITCH_APPS,
  buildCcSwitchDeepLink,
  ccSwitchEndpoint,
  ccSwitchImportBlockReason,
  collectCcSwitchModels,
  defaultCcSwitchName,
  maskSecret,
} from '../src/core/cc-switch.ts'

test('cc_switch_link_builder', async t => {
  await t.test('应用清单与默认主机名', () => {
    assert.deepEqual(CC_SWITCH_APPS.map(a => a.id), ['claude', 'codex', 'gemini', 'opencode', 'openclaw'])
    assert.equal(defaultCcSwitchName('手机专用'), 'Agent2API · 手机专用')
    assert.equal(defaultCcSwitchName('  '), 'Agent2API')
  })

  await t.test('maskSecret 脱敏规则', () => {
    assert.equal(maskSecret(''), '')
    assert.equal(maskSecret('short'), '••••••••')
    assert.equal(maskSecret('sk-1234567890abcdef'), 'sk-12345••••••••cdef')
  })

  await t.test('endpoint 按应用追加协议后缀并去掉尾斜杠', () => {
    assert.equal(ccSwitchEndpoint('http://192.168.1.2:3065/', 'claude'), 'http://192.168.1.2:3065')
    assert.equal(ccSwitchEndpoint('http://192.168.1.2:3065/', 'codex'), 'http://192.168.1.2:3065/v1')
    assert.equal(ccSwitchEndpoint('http://x', 'gemini'), 'http://x')
  })

  await t.test('claude 深链带 Anthropic 四档模型与完整密钥', () => {
    const link = buildCcSwitchDeepLink({
      app: 'claude', name: ' Agent2API · A ', endpoint: 'http://h:3065/', apiKey: 'sk-abcdefghijklmnop',
      model: 'm-main', sonnetModel: 'm-s', opusModel: 'm-o', haikuModel: 'm-h',
    })
    const url = new URL(link)
    assert.equal(url.protocol, 'ccswitch:')
    assert.equal(url.host, 'v1')
    assert.equal(url.pathname, '/import')
    assert.equal(url.searchParams.get('resource'), 'provider')
    assert.equal(url.searchParams.get('app'), 'claude')
    assert.equal(url.searchParams.get('name'), 'Agent2API · A')
    assert.equal(url.searchParams.get('endpoint'), 'http://h:3065')
    assert.equal(url.searchParams.get('apiKey'), 'sk-abcdefghijklmnop')
    assert.equal(url.searchParams.get('model'), 'm-main')
    assert.equal(url.searchParams.get('sonnetModel'), 'm-s')
    assert.equal(url.searchParams.get('opusModel'), 'm-o')
    assert.equal(url.searchParams.get('haikuModel'), 'm-h')
  })

  await t.test('非 claude 不带档位参数；maskKey 只进预览', () => {
    const link = buildCcSwitchDeepLink({
      app: 'codex', name: '', endpoint: 'http://h:3065/v1', apiKey: 'sk-abcdefghijklmnop',
      model: 'm-main', sonnetModel: 'm-s', opusModel: 'm-o', haikuModel: 'm-h', maskKey: true,
    })
    const url = new URL(link)
    assert.equal(url.searchParams.get('name'), 'Agent2API')
    assert.equal(url.searchParams.get('sonnetModel'), null)
    assert.equal(url.searchParams.get('opusModel'), null)
    assert.equal(url.searchParams.get('haikuModel'), null)
    assert.equal(url.searchParams.get('apiKey'), 'sk-abcde••••••••mnop')
  })
})

test('cc_switch_model_collection', async t => {
  const table = { openai: ['gpt-4o', 'gpt-4.1'], anthropic: ['claude-sonnet', 'claude-opus'] }
  const groups = [{ id: 'g1', name: '主力', model: 'route-main' }]
  const accounts = [{ id: 'a1', provider: 'anthropic' }]

  await t.test('未设路由组白名单时：路由组模型在前，其余模型按提供商继续列出', () => {
    const list = collectCcSwitchModels({}, groups, accounts, table)
    assert.equal(list[0].id, 'route-main')
    assert.equal(list[0].label, 'route-main（主力）')
    assert.deepEqual(list.slice(1).map(x => x.id), ['gpt-4o', 'gpt-4.1', 'claude-sonnet', 'claude-opus'])
  })

  await t.test('仅绑定路由组白名单且无模型名单时只列路由组模型', () => {
    const list = collectCcSwitchModels({ allowedRoutingGroups: ['g1'] }, groups, accounts, table)
    assert.deepEqual(list.map(x => x.id), ['route-main'])
  })

  await t.test('模型白名单直接列出选中模型', () => {
    const list = collectCcSwitchModels({ allowedModels: ['claude-opus'], modelListMode: 'allow' }, groups, accounts, table)
    assert.deepEqual(list.map(x => x.id), ['route-main', 'claude-opus'])
  })

  await t.test('提供商白名单决定默认模型集合', () => {
    const list = collectCcSwitchModels({ allowedProviders: ['anthropic'] }, groups, accounts, table)
    assert.deepEqual(list.map(x => x.id), ['route-main', 'claude-sonnet', 'claude-opus'])
  })

  await t.test('模型黑名单剔除对应模型', () => {
    const list = collectCcSwitchModels({ allowedModels: ['gpt-4o'], modelListMode: 'deny', allowedProviders: ['openai'] }, groups, accounts, table)
    assert.deepEqual(list.map(x => x.id), ['route-main', 'gpt-4.1'])
  })

  await t.test('账号白名单把账号提供商并入候选', () => {
    const list = collectCcSwitchModels({ allowedAccounts: ['a1'] }, groups, accounts, table)
    assert.deepEqual(list.map(x => x.id), ['route-main', 'claude-sonnet', 'claude-opus'])
  })
})

test('cc_switch_import_guard', async t => {
  await t.test('停用 / 过期 / 缺 Key 各自给出原因', () => {
    assert.equal(ccSwitchImportBlockReason({ enabled: false, key: 'k' }), 'disabled')
    assert.equal(ccSwitchImportBlockReason({ enabled: true, expiresAt: 100, key: 'k' }, 200), 'expired')
    assert.equal(ccSwitchImportBlockReason({ enabled: true, expired: true, key: 'k' }), 'expired')
    assert.equal(ccSwitchImportBlockReason({ enabled: true, masked: 'sk-••••' }, 200), 'no-key')
    assert.equal(ccSwitchImportBlockReason({ enabled: true, expiresAt: 999, key: 'k' }, 200), null)
    assert.equal(ccSwitchImportBlockReason({ key: 'k' }, 200), null)
  })
})
