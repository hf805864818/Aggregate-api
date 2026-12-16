// 插件设置写能力纯逻辑单测（N-16：检查计划 / 运行容量 / 出网代理）。
//
// 跑法：npm --prefix desktop-tauri/mobile run test:unit
// 被测模块 `src/core/plugins-settings-model.ts` 零 import（不碰网络 / React），
// 断言里的 `t` 用直通 stub，只验证结构不验证译文。

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  buildCapacitySettings,
  buildProxyChoices,
  CAPACITY_FIELDS,
  capacitySettingsEqual,
  channelChoiceOf,
  channelPatchOf,
  CHECK_INTERVAL_MAX,
  CHECK_INTERVAL_MIN,
  normalizeCapacitySettings,
  DEFAULT_CAPACITY_SETTINGS,
  PROXY_DIRECT_VALUE,
  PROXY_OTHER_VALUE,
  PROXY_POOL_PREFIX,
  proxyChoiceFromDescription,
  proxyDisplayLabel,
  proxyPayloadForChoice,
  proxyPoolAddress,
  proxyPoolItemLabel,
  validateCapacityDraft,
  validateCheckInterval,
  capacityDraftFrom,
} from '../src/core/plugins-settings-model.ts'

const t = (key, params = {}) => {
  let out = key
  for (const [name, value] of Object.entries(params)) out = out.split(`{${name}}`).join(String(value))
  return out
}

test('check_interval_validation_matches_backend_1_to_1440', async t2 => {
  await t2.test('边界内合法（含字符串形式与前后空白）', () => {
    assert.deepEqual(validateCheckInterval('1'), { ok: true, value: 1 })
    assert.deepEqual(validateCheckInterval('1440'), { ok: true, value: 1440 })
    assert.deepEqual(validateCheckInterval(' 30 '), { ok: true, value: 30 })
    assert.deepEqual(validateCheckInterval(60), { ok: true, value: 60 })
    assert.equal(CHECK_INTERVAL_MIN, 1)
    assert.equal(CHECK_INTERVAL_MAX, 1440)
  })
  await t2.test('越界 / 非整数 / 空串分别给出原因', () => {
    assert.deepEqual(validateCheckInterval('0'), { ok: false, reason: 'range' })
    assert.deepEqual(validateCheckInterval('1441'), { ok: false, reason: 'range' })
    assert.deepEqual(validateCheckInterval('1.5'), { ok: false, reason: 'not-integer' })
    assert.deepEqual(validateCheckInterval('abc'), { ok: false, reason: 'not-integer' })
    assert.deepEqual(validateCheckInterval(''), { ok: false, reason: 'empty' })
    assert.deepEqual(validateCheckInterval('   '), { ok: false, reason: 'empty' })
  })
})

test('channel_choice_never_emits_both_false', async () => {
  assert.equal(channelChoiceOf(null), 'stable')
  assert.equal(channelChoiceOf({ stable: true, beta: false }), 'stable')
  assert.equal(channelChoiceOf({ stable: false, beta: true }), 'beta')
  assert.equal(channelChoiceOf({ stable: true, beta: true }), 'both')
  assert.deepEqual(channelPatchOf('stable'), { stable: true, beta: false })
  assert.deepEqual(channelPatchOf('beta'), { stable: false, beta: true })
  assert.deepEqual(channelPatchOf('both'), { stable: true, beta: true })
})

test('capacity_settings_normalize_and_validate', async t2 => {
  await t2.test('缺字段回落后端默认值，非法 providerLimits 被丢弃', () => {
    assert.deepEqual(normalizeCapacitySettings(null), DEFAULT_CAPACITY_SETTINGS)
    const partial = normalizeCapacitySettings({
      mode: 'manual',
      maxConversations: 256,
      providerLimits: { zcode: 12, bad: -1, nan: 'x', zero: 0 },
    })
    assert.equal(partial.mode, 'manual')
    assert.equal(partial.maxConversations, 256)
    assert.equal(partial.maxInteractive, DEFAULT_CAPACITY_SETTINGS.maxInteractive)
    assert.deepEqual(partial.providerLimits, { zcode: 12 })
    assert.equal(normalizeCapacitySettings({ mode: 'weird' }).mode, 'auto')
  })

  await t2.test('字段边界：maxConversations 1–4096，超出报对应字段', () => {
    const draft = capacityDraftFrom(DEFAULT_CAPACITY_SETTINGS)
    const parsed = validateCapacityDraft(draft)
    assert.equal(parsed.ok, true)
    assert.equal(parsed.fields.maxConversations, 1024)

    const tooLow = validateCapacityDraft({ ...draft, maxConversations: '0' })
    assert.equal(tooLow.ok, false)
    assert.equal(tooLow.error.key, 'maxConversations')
    assert.equal(tooLow.error.reason, 'range')
    assert.equal(tooLow.error.min, 1)
    assert.equal(tooLow.error.max, 4096)

    const tooHigh = validateCapacityDraft({ ...draft, maxConnections: '32769' })
    assert.equal(tooHigh.ok, false)
    assert.equal(tooHigh.error.key, 'maxConnections')
    assert.equal(tooHigh.error.range ?? tooHigh.error.reason, 'range')

    const notInt = validateCapacityDraft({ ...draft, maxInteractive: '4.5' })
    assert.equal(notInt.ok, false)
    assert.equal(notInt.error.reason, 'not-integer')

    const empty = validateCapacityDraft({ ...draft, queueRequests: '' })
    assert.equal(empty.ok, false)
    assert.equal(empty.error.reason, 'empty')
  })

  await t2.test('运行内存只允许 0（自动）或 128–262144', () => {
    const draft = capacityDraftFrom(DEFAULT_CAPACITY_SETTINGS)
    assert.equal(validateCapacityDraft({ ...draft, memoryMib: '0' }).ok, true)
    assert.equal(validateCapacityDraft({ ...draft, memoryMib: '128' }).ok, true)
    assert.equal(validateCapacityDraft({ ...draft, memoryMib: '262144' }).ok, true)
    for (const bad of ['1', '127', '262145', '-1']) {
      const result = validateCapacityDraft({ ...draft, memoryMib: bad })
      assert.equal(result.ok, false, `${bad} 应被拒`)
      assert.equal(result.error.reason, 'memory')
      assert.equal(result.error.key, 'memoryMib')
    }
  })

  await t2.test('每个字段的边界与 CAPACITY_FIELDS 一致（min / max 各一个合法值）', () => {
    for (const field of CAPACITY_FIELDS) {
      assert.ok(field.min <= field.max)
      const draft = capacityDraftFrom(DEFAULT_CAPACITY_SETTINGS)
      if (field.key === 'memoryMib') {
        assert.equal(validateCapacityDraft({ ...draft, memoryMib: '0' }).ok, false === false)
        assert.equal(validateCapacityDraft({ ...draft, memoryMib: '128' }).ok, true)
        assert.equal(validateCapacityDraft({ ...draft, memoryMib: '262144' }).ok, true)
        continue
      }
      assert.equal(validateCapacityDraft({ ...draft, [field.key]: String(field.min) }).ok, true, `${field.key} min`)
      assert.equal(validateCapacityDraft({ ...draft, [field.key]: String(field.max) }).ok, true, `${field.key} max`)
      assert.equal(validateCapacityDraft({ ...draft, [field.key]: String(field.min - 1) }).ok, false, `${field.key} min-1`)
      assert.equal(validateCapacityDraft({ ...draft, [field.key]: String(field.max + 1) }).ok, false, `${field.key} max+1`)
    }
  })

  await t2.test('buildCapacitySettings 保留 providerLimits 与 mode；相等比较与键序无关', () => {
    const base = { ...DEFAULT_CAPACITY_SETTINGS, providerLimits: { a: 2, b: 3 } }
    const next = buildCapacitySettings(base, { ...base, mode: 'manual', maxConversations: 512 })
    assert.equal(next.mode, 'manual')
    assert.equal(next.maxConversations, 512)
    assert.deepEqual(next.providerLimits, { a: 2, b: 3 })
    assert.equal(capacitySettingsEqual(next, { ...next, providerLimits: { b: 3, a: 2 } }), true)
    assert.equal(capacitySettingsEqual(next, { ...next, maxConversations: 513 }), false)
    assert.equal(capacitySettingsEqual(next, { ...next, mode: 'auto' }), false)
  })
})

test('proxy_choice_mapping_and_options', async t2 => {
  await t2.test('描述 → 下拉值：系统 / 直连 / 代理池条目 / 其它 / 坏形状不回落默认项', () => {
    assert.equal(proxyChoiceFromDescription(null), '')
    assert.equal(proxyChoiceFromDescription({ source: 'system' }), '')
    assert.equal(proxyChoiceFromDescription({ source: 'direct' }), PROXY_DIRECT_VALUE)
    assert.equal(
      proxyChoiceFromDescription({ source: 'pool', config: { source: 'pool', proxyId: 'p1' } }),
      `${PROXY_POOL_PREFIX}p1`,
    )
    assert.equal(proxyChoiceFromDescription({ source: 'clash', config: { source: 'clash' } }), PROXY_OTHER_VALUE)
    // source=pool 但缺 proxyId：不能当成第一条池条目，落到只读占位
    assert.equal(proxyChoiceFromDescription({ source: 'pool', config: { source: 'pool' } }), PROXY_OTHER_VALUE)
  })

  await t2.test('下拉值 → 保存载荷：系统 null / 直连 / 池引用；占位与未知值不可保存', () => {
    assert.equal(proxyPayloadForChoice(''), null)
    assert.deepEqual(proxyPayloadForChoice(PROXY_DIRECT_VALUE), { source: 'direct' })
    assert.deepEqual(proxyPayloadForChoice(`${PROXY_POOL_PREFIX}p1`), { source: 'pool', proxyId: 'p1' })
    assert.equal(proxyPayloadForChoice(PROXY_OTHER_VALUE), undefined)
    assert.equal(proxyPayloadForChoice(`${PROXY_POOL_PREFIX}   `), undefined)
    assert.equal(proxyPayloadForChoice('__hint_pool__'), undefined)
  })

  await t2.test('选项：系统代理 / 直连 / 池条目，禁用与解析失败置灰', () => {
    const pool = [
      { id: 'p1', name: '直连出口', source: 'clash', enabled: true, protocol: 'http', host: '1.2.3.4', port: 8080 },
      { id: 'p2', name: '禁用项', source: 'custom', enabled: false, protocol: 'socks5', host: '5.6.7.8', port: 1080 },
      { id: 'p3', name: '坏项', source: 'clash', enabled: true, resolveError: '解析失败' },
    ]
    const result = buildProxyChoices(
      { source: 'pool', label: '直连出口', config: { source: 'pool', proxyId: 'p1' } },
      pool,
      t,
    )
    assert.equal(result.current, 'pool:p1')
    assert.equal(result.broken, false)
    assert.equal(result.choices[0].value, '')
    assert.equal(result.choices[0].label, '系统代理')
    assert.equal(result.choices[1].value, PROXY_DIRECT_VALUE)
    assert.equal(result.choices[1].label, '直连')
    const p1 = result.choices.find(item => item.value === 'pool:p1')
    assert.ok(p1.label.includes('直连出口'))
    assert.ok(p1.label.includes('http://1.2.3.4:8080'))
    assert.equal(p1.disabled, false)
    assert.equal(result.choices.find(item => item.value === 'pool:p2').disabled, true)
    assert.equal(result.choices.find(item => item.value === 'pool:p3').disabled, true)
  })

  await t2.test('当前值来自自定义 / Clash 时补一条只读占位；错误原样带出', () => {
    const result = buildProxyChoices(
      { source: 'custom', label: '公司代理', error: '连接被拒绝', config: { source: 'custom' } },
      [],
      t,
    )
    assert.equal(result.current, PROXY_OTHER_VALUE)
    assert.equal(result.broken, true)
    assert.equal(result.error, '连接被拒绝')
    const other = result.choices.find(item => item.value === PROXY_OTHER_VALUE)
    assert.equal(other.label, '公司代理')
    assert.equal(other.disabled, true)
  })

  await t2.test('池条目文案与地址（含 IPv6 方括号）', () => {
    const item = {
      id: 'p4',
      name: 'v6',
      source: 'custom',
      protocol: 'http',
      host: '2001:db8::1',
      port: 3128,
      usedBy: ['a', 'b'],
    }
    assert.equal(proxyPoolAddress(item), 'http://[2001:db8::1]:3128')
    const label = proxyPoolItemLabel(item, t)
    assert.ok(label.includes('v6'))
    assert.ok(label.includes('http://[2001:db8::1]:3128'))
    assert.ok(label.includes('2 个账号在用'))
    assert.equal(proxyDisplayLabel(null, t), '系统代理')
    assert.equal(proxyDisplayLabel({ source: 'direct', label: '直连' }, t), '直连')
    assert.equal(proxyDisplayLabel({ source: 'pool', label: '出口 A' }, t), '出口 A')
    assert.equal(proxyDisplayLabel({ source: 'custom', label: '' }, t), '指定代理')
  })
})
