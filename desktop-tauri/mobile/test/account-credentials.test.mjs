// N-03 账号凭证查看 / 凭证与套餐编辑的纯逻辑单测。
//
// 跑法：npm --prefix desktop-tauri/mobile run test:unit
// 或：node --test desktop-tauri/mobile/test/account-credentials.test.mjs
//
// 被测模块 `src/core/account-credentials.ts` 不 import React / 网络 / i18n，
// Node ≥ 22.6 的类型擦除可直接加载。

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  apiKeyClearPatch,
  apiKeyPatch,
  balanceFieldConfigured,
  balanceQueryClearPatch,
  balanceQueryConfigured,
  balanceQueryDraftOf,
  balanceQueryPatchDirty,
  balanceQueryPatchFor,
  balanceSpecOf,
  balanceTokenClearPatch,
  balanceTokenPatch,
  buildRevealConfirmRequest,
  canRevealCredentials,
  isCustomAccountProvider,
  noAuthPatch,
  normalizeRevealFields,
  normalizeZcodePlan,
  readBalanceQueryChanges,
  revealErrorKind,
  revealProbeRequest,
  supportsPlanChannel,
  ZCODE_PLAN_CODING,
  ZCODE_PLAN_START,
  zcodePlanPatch,
} from '../src/core/account-credentials.ts'

test('reveal_credentials_request_shape', async t => {
  await t.test('probe 只带 probe: true，绝不带密码或 confirm', () => {
    assert.deepEqual(revealProbeRequest(), { probe: true })
    assert.deepEqual(Object.keys(revealProbeRequest()), ['probe'])
  })

  await t.test('未开启面板密码：必须显式 confirm: true', () => {
    assert.deepEqual(buildRevealConfirmRequest(false, ''), { ok: true, request: { confirm: true } })
    assert.deepEqual(buildRevealConfirmRequest(false, 'ignored'), { ok: true, request: { confirm: true } })
  })

  await t.test('开启面板密码：空 / 纯空白视为未填，返回 password_required', () => {
    assert.deepEqual(buildRevealConfirmRequest(true, ''), { ok: false, error: 'password_required' })
    assert.deepEqual(buildRevealConfirmRequest(true, '   '), { ok: false, error: 'password_required' })
  })

  await t.test('开启面板密码：密码原样发送（不做 trim，保留首尾空格）', () => {
    assert.deepEqual(buildRevealConfirmRequest(true, ' pass word '), {
      ok: true,
      request: { password: ' pass word ' },
    })
  })
})

test('reveal_credentials_response_and_errors', async t => {
  await t.test('归一化 fields：保留合法项，丢弃畸形项，label 缺省回落 key', () => {
    const input = [
      { key: 'apiKey', label: 'API Key', value: 'sk-abc' },
      { key: ' balanceToken ', label: '', value: 'bt-1' },
      { key: '', label: 'x', value: 'v' },
      { key: 'bad', label: 'Bad' },
      { key: 'num', label: 'N', value: 123 },
      null,
      'str',
    ]
    const out = normalizeRevealFields(input)
    assert.deepEqual(out, [
      { key: 'apiKey', label: 'API Key', value: 'sk-abc' },
      { key: 'balanceToken', label: 'balanceToken', value: 'bt-1' },
    ])
    // 不改动入参
    assert.equal(input.length, 7)
    assert.deepEqual(normalizeRevealFields(undefined), [])
    assert.deepEqual(normalizeRevealFields({ fields: [] }), [])
  })

  await t.test('错误分类：密码错 / 无权限 / 账号不存在 / 其它', () => {
    assert.equal(revealErrorKind(403, '面板密码错误'), 'password')
    assert.equal(revealErrorKind(403, 'Incorrect password'), 'password')
    assert.equal(revealErrorKind(403, 'management_access_denied'), 'forbidden')
    assert.equal(revealErrorKind(401, 'panel_login_required'), 'forbidden')
    assert.equal(revealErrorKind(404, '账号不存在'), 'not_found')
    assert.equal(revealErrorKind(500, 'boom'), 'generic')
    assert.equal(revealErrorKind(0, '无法连接网关'), 'generic')
  })

  await t.test('桌面端专用账号（desktop: true）不支持查看凭证', () => {
    assert.equal(canRevealCredentials({ desktop: true }), false)
    assert.equal(canRevealCredentials({ desktop: false }), true)
    assert.equal(canRevealCredentials({}), true)
    assert.equal(canRevealCredentials(null), true)
  })
})

test('account_capability_detection', async t => {
  await t.test('自定义账号按 provider 前缀判定', () => {
    assert.equal(isCustomAccountProvider('custom-abc'), true)
    assert.equal(isCustomAccountProvider('custom-'), true)
    assert.equal(isCustomAccountProvider('catpaw'), false)
    assert.equal(isCustomAccountProvider(undefined), false)
  })

  await t.test('仅 ZCode 国内 / 国际版支持套餐通道', () => {
    assert.equal(supportsPlanChannel('zcode'), true)
    assert.equal(supportsPlanChannel('zcode-intl'), true)
    assert.equal(supportsPlanChannel(' ZCode-Intl '), true)
    assert.equal(supportsPlanChannel('catpaw'), false)
    assert.equal(supportsPlanChannel(''), false)
  })

  await t.test('套餐通道归一化：缺省 / 未知回落 coding-plan', () => {
    assert.equal(normalizeZcodePlan('start-plan'), ZCODE_PLAN_START)
    assert.equal(normalizeZcodePlan('coding-plan'), ZCODE_PLAN_CODING)
    assert.equal(normalizeZcodePlan(undefined), ZCODE_PLAN_CODING)
    assert.equal(normalizeZcodePlan('bogus'), ZCODE_PLAN_CODING)
    assert.deepEqual(zcodePlanPatch('start-plan'), { zcodePlan: 'start-plan' })
    assert.deepEqual(zcodePlanPatch('nope'), { zcodePlan: 'coding-plan' })
  })
})

test('credential_patch_helpers', async t => {
  await t.test('API Key：trim 后非空才写入，清除传 null', () => {
    assert.deepEqual(apiKeyPatch('  sk-123  '), { apiKey: 'sk-123' })
    assert.equal(apiKeyPatch('   '), null)
    assert.equal(apiKeyPatch(''), null)
    assert.deepEqual(apiKeyClearPatch(), { apiKey: null })
  })

  await t.test('无需鉴权 / 余额查询凭证（CatPaw）补丁', () => {
    assert.deepEqual(noAuthPatch(true), { noAuth: true })
    assert.deepEqual(noAuthPatch(false), { noAuth: false })
    assert.deepEqual(balanceTokenPatch(' bt-9 '), { balanceToken: 'bt-9' })
    assert.equal(balanceTokenPatch('  '), null)
    assert.deepEqual(balanceTokenClearPatch(), { balanceToken: null })
  })
})

test('balance_query_scheme_logic', async t => {
  await t.test('方案字段表与桌面 balance-query.tsx 对齐', () => {
    assert.deepEqual(balanceSpecOf('new_api')?.fields.map(f => [f.key, f.secret]), [
      ['accessToken', true],
      ['userId', false],
    ])
    assert.deepEqual(balanceSpecOf('sensenova')?.fields.map(f => [f.key, f.secret]), [
      ['username', false],
      ['password', true],
    ])
    assert.deepEqual(balanceSpecOf('zhipu')?.fields.map(f => [f.key, f.secret]), [
      ['token', true],
    ])
    assert.deepEqual(balanceSpecOf('deepseek')?.fields, [])
    assert.equal(balanceSpecOf('unknown'), null)
    assert.equal(balanceSpecOf(undefined), null)
  })

  await t.test('has* 标记判定密字段是否已配置（非密字段恒 false）', () => {
    const query = { hasAccessToken: true, hasPassword: false, hasToken: true }
    assert.equal(balanceFieldConfigured(query, { key: 'accessToken', secret: true }), true)
    assert.equal(balanceFieldConfigured(query, { key: 'password', secret: true }), false)
    assert.equal(balanceFieldConfigured(query, { key: 'token', secret: true }), true)
    assert.equal(balanceFieldConfigured(query, { key: 'userId', secret: false }), false)
  })

  await t.test('方案凭证是否配齐：new_api / sensenova / zhipu / 其他', () => {
    assert.equal(balanceQueryConfigured({ scheme: 'new_api', hasAccessToken: false }), false)
    assert.equal(balanceQueryConfigured({ scheme: 'new_api', hasAccessToken: true }), true)
    assert.equal(balanceQueryConfigured({ scheme: 'sensenova', username: 'u', hasPassword: false }), false)
    assert.equal(balanceQueryConfigured({ scheme: 'sensenova', username: ' ', hasPassword: true }), false)
    assert.equal(balanceQueryConfigured({ scheme: 'sensenova', username: 'u', hasPassword: true }), true)
    assert.equal(balanceQueryConfigured({ scheme: 'zhipu', hasToken: false }), false)
    assert.equal(balanceQueryConfigured({ scheme: 'zhipu', hasToken: true }), true)
    assert.equal(balanceQueryConfigured({ scheme: 'deepseek' }), true)
  })

  await t.test('草稿：密字段恒空串，非密字段回显', () => {
    assert.deepEqual(
      balanceQueryDraftOf({ scheme: 'new_api', userId: '42', username: 'u', hasAccessToken: true }),
      { userId: '42', username: 'u', accessToken: '', password: '', token: '' },
    )
    assert.deepEqual(
      balanceQueryDraftOf(undefined),
      { userId: '', username: '', accessToken: '', password: '', token: '' },
    )
  })

  await t.test('读改动：密字段留空 = 不修改，非密字段原样提交，空方案返回 null', () => {
    assert.deepEqual(
      readBalanceQueryChanges('new_api', { userId: '42', accessToken: '', password: '', token: '', username: '' }),
      { userId: '42' },
    )
    assert.deepEqual(
      readBalanceQueryChanges('new_api', { userId: '42', accessToken: ' tok ', password: '', token: '', username: '' }),
      { userId: '42', accessToken: 'tok' },
    )
    assert.deepEqual(
      readBalanceQueryChanges('sensenova', { userId: '', accessToken: '', username: ' alice ', password: '', token: '' }),
      { username: 'alice' },
    )
    assert.equal(readBalanceQueryChanges('deepseek', { userId: 'x' }), null)
    assert.equal(readBalanceQueryChanges('unknown', { userId: 'x' }), null)
  })

  await t.test('脏检查：仅密字段非空或非密字段变化才算改动', () => {
    const query = { scheme: 'new_api', userId: '42', hasAccessToken: true }
    assert.equal(balanceQueryPatchDirty(query, 'new_api', { userId: '42' }), false)
    assert.equal(balanceQueryPatchDirty(query, 'new_api', { userId: '43' }), true)
    assert.equal(balanceQueryPatchDirty(query, 'new_api', { userId: '42', accessToken: 'new-token' }), true)
    assert.equal(balanceQueryPatchDirty(query, 'deepseek', { userId: '42' }), false)
  })

  await t.test('清除密字段与包装补丁', () => {
    assert.deepEqual(balanceQueryClearPatch('accessToken'), { balanceQuery: { accessToken: null } })
    assert.deepEqual(balanceQueryPatchFor({ userId: '7' }), { balanceQuery: { userId: '7' } })
  })
})
