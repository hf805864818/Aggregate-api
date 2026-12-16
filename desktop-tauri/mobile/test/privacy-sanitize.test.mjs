import test from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'

register('./ts-resolve-hook.mjs', import.meta.url)
const privacy = await import('../src/core/privacy-rules.ts')
const sanitize = await import('../src/core/sanitize-rules.ts')

const PROVIDERS = [
  { id: 'workbuddy', label: 'WorkBuddy' },
  { id: 'workbuddy-intl', label: 'WorkBuddy Intl' },
  { id: 'openai', label: 'OpenAI' },
]

function makePrivacyServer(overrides = {}) {
  return {
    enabled: true,
    reversible: true,
    ephemeralPlaceholders: false,
    action: 'mask',
    secrets: true,
    personal: true,
    categories: { email: true, bucket: true },
    kindActions: { EMAIL: 'warn' },
    words: ['ProjectX', '内部域名'],
    wordsIgnoreCase: true,
    wordsWholeWord: false,
    customRules: [
      { id: 'priv-1', name: '内部令牌', kind: 'CUSTOM', enabled: true, matchType: 'prefix', pattern: 'corp_sec_' },
      { id: 'priv-2', name: '工号', kind: 'EMP_ID', enabled: false, matchType: 'regex', pattern: 'EMP-\\d{6}', action: 'block' },
    ],
    allowlist: ['example@company.com'],
    providerMode: 'exclude',
    providers: ['openai'],
    providerOptions: PROVIDERS,
    categoryOptions: undefined,
    vaultEntries: 3,
    revision: 'a'.repeat(64),
    saved: true,
    limits: { maxWords: 5, maxWordChars: 10, maxAllowlist: 3, maxCustomRules: 2 },
    ...overrides,
  }
}

function privacyReady(overrides = {}) {
  const state = privacy.privacyStateFrom(makePrivacyServer(overrides), privacy.INITIAL_PRIVACY)
  assert.equal(state.status, 'ready')
  return state
}

function makeSanitizeServer(overrides = {}) {
  const literals = [
    { id: 'default-1', name: '客户端特征句', enabled: true, matchType: 'literal', pattern: 'You are Claude Code', replacement: '', repeat: false, roles: [] },
    { id: 'default-2', name: '计费表头', enabled: true, matchType: 'literal', pattern: 'x-anthropic-billing', replacement: '', repeat: false, roles: ['system', 'user'] },
  ]
  return {
    sanitizeBlacklistFingerprints: true,
    sanitizeFingerprintRules: literals,
    sanitizeFingerprintProviders: ['workbuddy', 'workbuddy-intl'],
    defaultProviders: ['workbuddy', 'workbuddy-intl'],
    defaultRules: literals,
    customRules: false,
    providerOptions: PROVIDERS,
    roleOptions: ['system', 'developer', 'user', 'assistant', 'tool', 'function'],
    limits: { maxRules: 200, maxNameChars: 128, maxPatternChars: 4096, maxReplacementChars: 4096 },
    ...overrides,
  }
}

function sanitizeReady(overrides = {}) {
  const state = sanitize.sanitizeStateFrom(makeSanitizeServer(overrides), sanitize.INITIAL_SANITIZE)
  assert.equal(state.status, 'ready')
  return state
}

test('privacyStateFrom 解析完整字段、默认类别与限额', () => {
  const state = privacyReady()
  assert.equal(state.enabled, true)
  assert.equal(state.personal, true)
  assert.equal(state.categories.email, true)
  assert.equal(state.categories.bucket, true)
  assert.equal(state.categories.phone_cn, true, '未返回的类别沿用默认值')
  assert.deepEqual(state.kindActions, { EMAIL: 'warn' })
  assert.equal(state.customRules.length, 2)
  assert.equal(state.customRules[1].action, 'block')
  assert.equal(state.customRules[0].action, undefined)
  assert.equal(state.providerMode, 'exclude')
  assert.deepEqual(state.providers, ['openai'])
  assert.equal(state.providerOptions.length, 3)
  assert.equal(state.categoryOptions.length, 14)
  assert.equal(state.vaultEntries, 3)
  assert.equal(state.revision, 'a'.repeat(64))
  assert.equal(state.limits.maxWords, 5)
  assert.equal(state.limits.maxWordChars, 10)
  assert.equal(state.limits.maxRegexChars, 500, '缺失的限额回落到默认值')
  assert.equal(state.limits.maxTestTextBytes, 32 * 1024)
})

test('privacyStateFrom 非法/旧后端响应标记 unavailable，不污染原状态', () => {
  const previous = privacyReady()
  assert.equal(privacy.privacyStateFrom(null, previous).status, 'unavailable')
  assert.equal(privacy.privacyStateFrom({}, previous).status, 'unavailable')
  assert.equal(privacy.privacyStateFrom({ enabled: 'yes' }, previous).status, 'unavailable')
  const failed = privacy.privacyStateFrom({}, previous)
  assert.equal(failed.enabled, previous.enabled, '保留旧值供界面展示不可用文案')
})

test('privacyStateFrom 过滤非法 kindActions / customRules / providerMode', () => {
  const state = privacyReady({
    enabled: false,
    action: 'nope',
    providerMode: 'whatever',
    kindActions: { EMAIL: 'bogus', PHONE_CN: 'block' },
    customRules: [
      { id: 'ok', name: 'n', kind: ' ', enabled: false, matchType: 'weird', pattern: 'abc' },
      { id: 1, name: 'bad' },
      null,
    ],
  })
  assert.equal(state.action, 'mask')
  assert.equal(state.providerMode, 'exclude')
  assert.deepEqual(state.kindActions, { PHONE_CN: 'block' })
  assert.equal(state.customRules.length, 1)
  assert.equal(state.customRules[0].kind, 'CUSTOM')
  assert.equal(state.customRules[0].matchType, 'prefix')
  assert.equal(state.customRules[0].enabled, false)
})

test('privacyPatchFrom 全量字段、revision 可选、测试补丁不带 revision', () => {
  const state = privacyReady()
  const savePatch = privacy.privacyPatchFrom(state, { includeRevision: true })
  assert.equal(savePatch.revision, state.revision)
  assert.equal(savePatch.enabled, true)
  assert.equal(savePatch.action, 'mask')
  assert.deepEqual(savePatch.words, ['ProjectX', '内部域名'])
  assert.deepEqual(savePatch.providers, ['openai'])
  assert.equal(savePatch.kindActions.EMAIL, 'warn')
  assert.deepEqual(savePatch.customRules[0], {
    id: 'priv-1', name: '内部令牌', kind: 'CUSTOM', enabled: true, matchType: 'prefix', pattern: 'corp_sec_',
  })
  assert.equal(savePatch.customRules[1].action, 'block')
  const testPatch = privacy.privacyTestPatchFrom(state)
  assert.equal('revision' in testPatch, false)
  const noRev = privacy.privacyPatchFrom({ ...state, revision: '' }, { includeRevision: true })
  assert.equal('revision' in noRev, false)
})

test('samePrivacyDraft 对字段与 kindActions 键顺序稳定', () => {
  const a = privacyReady()
  const clone = { ...a, categories: { ...a.categories }, kindActions: { EMAIL: 'warn' }, customRules: a.customRules.map(r => ({ ...r })) }
  assert.equal(privacy.samePrivacyDraft(a, clone), true)
  const reordered = { ...clone, kindActions: { PHONE_CN: 'block', EMAIL: 'warn' } }
  const reordered2 = { ...clone, kindActions: { EMAIL: 'warn', PHONE_CN: 'block' } }
  assert.equal(privacy.samePrivacyDraft(reordered, reordered2), true)
  assert.equal(privacy.samePrivacyDraft(a, { ...clone, enabled: false }), false)
  assert.equal(privacy.samePrivacyDraft(a, { ...clone, action: 'block' }), false)
  assert.equal(privacy.samePrivacyDraft(a, { ...clone, words: ['ProjectX'] }), false)
  assert.equal(privacy.samePrivacyDraft(a, { ...clone, categories: { ...a.categories, email: false } }), false)
  assert.equal(privacy.samePrivacyDraft(a, { ...clone, kindActions: { EMAIL: 'block' } }), false)
  assert.equal(privacy.samePrivacyDraft(a, { ...clone, customRules: [{ ...a.customRules[0], enabled: false }, a.customRules[1]] }), false)
  assert.equal(privacy.samePrivacyDraft(a, { ...clone, providers: [] }), false)
})

test('splitTerms 去空行、去首尾空白、忽略大小写去重', () => {
  assert.deepEqual(privacy.splitTerms('  Alpha \n\nalpha\nbeta \r\n Beta \n Gamma'), ['Alpha', 'beta', 'Gamma'])
  assert.deepEqual(privacy.splitTerms(''), [])
})

test('sanitizeKindInput 归一化占位符类别名', () => {
  assert.equal(privacy.sanitizeKindInput(' corp-secret key! ', 24), 'CORP_SECRET_KEY')
  assert.equal(privacy.sanitizeKindInput('', 24), 'CUSTOM')
  assert.equal(privacy.sanitizeKindInput('123abc', 24), 'CUSTOM_123ABC')
  assert.equal(privacy.sanitizeKindInput('abcdefghijklmnopqrstuvwxyz', 8), 'ABCDEFGH')
  const limits = privacy.INITIAL_PRIVACY.limits
  assert.equal(privacy.privacyRuleForApply({
    id: 'x', name: ' 规则 ', kind: 'my kind', enabled: true, matchType: 'prefix', pattern: ' corp_ ', action: undefined,
  }, limits).pattern, 'corp_')
  assert.equal(privacy.privacyRuleForApply({
    id: 'x', name: '规则', kind: 'my kind', enabled: true, matchType: 'prefix', pattern: 'corp_',
  }, limits).kind, 'MY_KIND')
})

test('validatePrivacyRule 校验名称/前缀长度/正则长度', () => {
  const limits = { ...privacy.INITIAL_PRIVACY.limits, maxNameChars: 4, minPrefixChars: 3, maxPrefixChars: 6, maxRegexChars: 10 }
  const base = { id: 'p', name: 'abcd', kind: 'CUSTOM', enabled: true, matchType: 'prefix', pattern: 'abc' }
  assert.equal(privacy.validatePrivacyRule(base, limits), '')
  assert.notEqual(privacy.validatePrivacyRule({ ...base, name: '  ' }, limits), '')
  assert.notEqual(privacy.validatePrivacyRule({ ...base, name: 'abcde' }, limits), '')
  assert.notEqual(privacy.validatePrivacyRule({ ...base, pattern: '' }, limits), '')
  assert.notEqual(privacy.validatePrivacyRule({ ...base, pattern: 'ab' }, limits), '')
  assert.notEqual(privacy.validatePrivacyRule({ ...base, pattern: 'abcdefg' }, limits), '')
  assert.equal(privacy.validatePrivacyRule({ ...base, matchType: 'regex', pattern: 'a'.repeat(10) }, limits), '')
  assert.notEqual(privacy.validatePrivacyRule({ ...base, matchType: 'regex', pattern: 'a'.repeat(11) }, limits), '')
})

test('validatePrivacyTerms / validatePrivacyDraft 对齐服务端上限', () => {
  const limits = { ...privacy.INITIAL_PRIVACY.limits, maxWords: 2, maxWordChars: 4, maxAllowlist: 1, maxCustomRules: 1 }
  assert.equal(privacy.validatePrivacyTerms(['abcd', 'ef'], ['ok'], limits), '')
  assert.notEqual(privacy.validatePrivacyTerms(['abcde'], [], limits), '')
  assert.notEqual(privacy.validatePrivacyTerms(['a', 'b', 'c'], [], limits), '')
  assert.notEqual(privacy.validatePrivacyTerms([], ['x', 'y'], limits), '')
  assert.notEqual(privacy.validatePrivacyTerms([], ['abcde'], limits), '')
  const state = privacyReady({ words: ['ok'], allowlist: ['ok'], limits: { maxCustomRules: 2 } })
  assert.equal(privacy.validatePrivacyDraft(state), '')
  assert.notEqual(privacy.validatePrivacyDraft({
    ...state,
    customRules: [{ id: 'bad', name: 'n', kind: 'CUSTOM', enabled: true, matchType: 'prefix', pattern: 'ab' }],
  }), '')
  assert.notEqual(privacy.validatePrivacyDraft({
    ...state,
    customRules: [state.customRules[0], { ...state.customRules[1], id: 'priv-3' }, { ...state.customRules[0], id: 'priv-4' }],
  }), '')
})

test('privacyTestTextError 校验空文本与 32KiB 上限', () => {
  const limits = privacy.INITIAL_PRIVACY.limits
  assert.notEqual(privacy.privacyTestTextError('   ', limits), '')
  assert.equal(privacy.privacyTestTextError('hello', limits), '')
  assert.notEqual(privacy.privacyTestTextError('a'.repeat(limits.maxTestTextBytes + 1), limits), '')
  assert.equal(privacy.utf8Bytes('中文'), 6)
})

test('parsePrivacyPreview 规整命中列表与拦截状态', () => {
  const parsed = privacy.parsePrivacyPreview({
    maskedText: 'hi <EMAIL_1>',
    restoredText: 'hi alice@example.com',
    blocked: false,
    blockMessage: null,
    matches: [
      { kind: 'EMAIL', label: 'x', count: 1, action: 'mask' },
      { kind: 'API_KEY', count: 2, action: 'block' },
      { kind: 5 },
    ],
  })
  assert.equal(parsed.maskedText, 'hi <EMAIL_1>')
  assert.equal(parsed.blocked, false)
  assert.equal(parsed.matches.length, 2)
  assert.equal(parsed.matches[1].action, 'block')
  assert.equal(parsed.matches[1].count, 2)
  assert.equal(parsed.matches[1].label, 'API_KEY')
  const blocked = privacy.parsePrivacyPreview({ blocked: true, blockMessage: '已拦截' })
  assert.equal(blocked.blocked, true)
  assert.equal(blocked.blockMessage, '已拦截')
  assert.equal(blocked.maskedText, '')
  assert.throws(() => privacy.parsePrivacyPreview(null))
})

test('setKindAction / toggleProvider 纯函数行为', () => {
  const base = { EMAIL: 'warn' }
  assert.deepEqual(privacy.setKindAction(base, 'PHONE_CN', 'block'), { EMAIL: 'warn', PHONE_CN: 'block' })
  assert.deepEqual(privacy.setKindAction(base, 'EMAIL', undefined), {})
  assert.deepEqual(base, { EMAIL: 'warn' })
  assert.deepEqual(privacy.toggleProvider(['openai'], 'workbuddy', true), ['openai', 'workbuddy'])
  assert.deepEqual(privacy.toggleProvider(['openai', 'workbuddy'], 'openai', false), ['workbuddy'])
  assert.deepEqual(privacy.toggleProvider(['openai'], 'openai', true), ['openai'])
})

test('sanitizeStateFrom 解析状态、角色顺序、可编辑性与旧后端降级', () => {
  const state = sanitizeReady()
  assert.equal(state.on, true)
  assert.equal(state.rules.length, 2)
  assert.deepEqual(state.rules[1].roles, ['system', 'user'])
  assert.deepEqual(state.providers, ['workbuddy', 'workbuddy-intl'])
  assert.deepEqual(state.options.map(o => o.id), ['workbuddy', 'workbuddy-intl', 'openai'])
  assert.equal(state.editable, true)
  assert.equal(state.roleScopeEditable, true)
  assert.equal(state.customRules, false)
  assert.equal(state.saved, true)

  const old = sanitize.sanitizeStateFrom({ sanitizeBlacklistFingerprints: false }, sanitize.INITIAL_SANITIZE)
  assert.equal(old.status, 'ready')
  assert.equal(old.editable, false)
  assert.equal(old.roleScopeEditable, false)
  assert.equal(old.rules.length, 0)
  const bad = sanitize.sanitizeStateFrom({ sanitizeBlacklistFingerprints: true, sanitizeFingerprintRules: [{ id: 'x' }] }, sanitize.INITIAL_SANITIZE)
  assert.equal(bad.editable, false)
  assert.equal(sanitize.sanitizeStateFrom(null, sanitize.INITIAL_SANITIZE).status, 'unavailable')
  const missingRole = sanitizeReady({
    sanitizeFingerprintRules: [
      { id: 'r', name: 'n', enabled: true, matchType: 'literal', pattern: 'p', replacement: '', roles: ['bogus'] },
    ],
  })
  assert.equal(missingRole.editable, false)
  const noRoles = sanitizeReady({
    sanitizeFingerprintRules: [
      { id: 'r', name: 'n', enabled: true, matchType: 'literal', pattern: 'p', replacement: '' },
    ],
  })
  assert.deepEqual(noRoles.rules[0].roles, [])
})

test('sameRules 比较顺序/角色顺序与字段', () => {
  const state = sanitizeReady()
  const clone = state.rules.map(rule => ({ ...rule, roles: [...rule.roles] }))
  assert.equal(sanitize.sameRules(state.rules, clone), true)
  assert.equal(sanitize.sameRules(state.rules, [clone[1], clone[0]]), false)
  clone[1].roles = ['user', 'system']
  assert.equal(sanitize.sameRules(state.rules, clone), true, '角色顺序不影响语义相等')
  clone[0].enabled = false
  assert.equal(sanitize.sameRules(state.rules, clone), false)
  clone[0].enabled = true
  clone[0].pattern = 'other'
  assert.equal(sanitize.sameRules(state.rules, clone), false)
})

test('validateSanitizeRule / sanitizeRuleForApply / visibleRuleText', () => {
  const limits = { maxRules: 200, maxNameChars: 4, maxPatternChars: 5, maxReplacementChars: 3 }
  const base = { id: 'r', name: 'abcd', enabled: true, matchType: 'literal', pattern: 'abc', replacement: 'x', repeat: false, roles: [] }
  assert.equal(sanitize.validateSanitizeRule(base, limits), '')
  assert.notEqual(sanitize.validateSanitizeRule({ ...base, name: '  ' }, limits), '')
  assert.notEqual(sanitize.validateSanitizeRule({ ...base, name: 'abcde' }, limits), '')
  assert.notEqual(sanitize.validateSanitizeRule({ ...base, pattern: '     ' }, limits), '')
  assert.notEqual(sanitize.validateSanitizeRule({ ...base, pattern: 'abcdef' }, limits), '')
  assert.notEqual(sanitize.validateSanitizeRule({ ...base, replacement: 'abcd' }, limits), '')

  const reordered = sanitize.sanitizeRuleForApply({
    ...base, name: '  n ', matchType: 'regex', replacement: '', repeat: true, roles: ['user', 'system', 'system'],
  })
  assert.equal(reordered.name, 'n')
  assert.deepEqual(reordered.roles, ['system', 'user'])
  assert.equal(reordered.repeat, true)
  assert.equal(sanitize.sanitizeRuleForApply({ ...reordered, replacement: 'x' }).repeat, false)
  assert.equal(sanitize.sanitizeRuleForApply({ ...reordered, matchType: 'literal' }).repeat, false)
  assert.equal(sanitize.visibleRuleText('a\u200bb'), 'a\\u{200b}b')
})

test('moveSanitizeRule 与 toggleSanitizeRole 不修改原数组', () => {
  const rules = sanitizeReady().rules
  const moved = sanitize.moveSanitizeRule(rules, 0, 1)
  assert.deepEqual(moved.map(r => r.id), ['default-2', 'default-1'])
  assert.deepEqual(rules.map(r => r.id), ['default-1', 'default-2'])
  assert.deepEqual(sanitize.moveSanitizeRule(rules, 0, -1).map(r => r.id), ['default-1', 'default-2'])
  assert.deepEqual(sanitize.moveSanitizeRule(rules, 1, 1).map(r => r.id), ['default-1', 'default-2'])
  const rule = rules[0]
  assert.deepEqual(sanitize.toggleSanitizeRole(rule, 'user', true).roles, ['user'])
  assert.deepEqual(sanitize.toggleSanitizeRole(rule, 'tool', true).roles, ['tool'])
  assert.deepEqual(sanitize.toggleSanitizeRole({ ...rule, roles: ['system', 'user'] }, 'system', false).roles, ['user'])
})

test('sanitizeRulesPayload 角色为空时省略 roles，非空按固定顺序输出', () => {
  const payload = sanitize.sanitizeRulesPayload([
    { id: 'a', name: ' A ', enabled: true, matchType: 'literal', pattern: 'p', replacement: '', repeat: false, roles: [] },
    { id: 'b', name: 'B', enabled: false, matchType: 'regex', pattern: 'x+', replacement: '', repeat: true, roles: ['user', 'system'] },
  ])
  assert.equal('roles' in payload[0], false)
  assert.equal(payload[0].name, 'A')
  assert.deepEqual(payload[1].roles, ['system', 'user'])
  assert.equal(payload[1].repeat, true)
})

test('initialSanitizeDraft 恢复范围与默认词表标志', () => {
  const selected = sanitizeReady()
  const d1 = sanitize.initialSanitizeDraft(selected)
  assert.equal(d1.scope, 'selected')
  assert.deepEqual(d1.providers, ['workbuddy', 'workbuddy-intl'])
  assert.equal(d1.restoreRules, false)
  assert.equal(sanitize.isDefaultRulesLabel(selected, d1), true)
  assert.equal(sanitize.sanitizePatchEmpty(sanitize.computeSanitizeSavePatch(selected, d1)), true)

  const empty = sanitizeReady({ sanitizeFingerprintProviders: [] })
  const d2 = sanitize.initialSanitizeDraft(empty)
  assert.equal(d2.scope, 'all')
  assert.deepEqual(d2.providers, [])
})

test('computeSanitizeSavePatch 只带改动字段，null 恢复默认语义', () => {
  const state = sanitizeReady()
  const base = sanitize.initialSanitizeDraft(state)

  // 仅开关
  let patch = sanitize.computeSanitizeSavePatch(state, { ...base, on: false })
  assert.deepEqual(patch, { sanitizeBlacklistFingerprints: false })

  // 规则改动
  const edited = base.rules.map((rule, index) => index === 0 ? { ...rule, pattern: 'new' } : rule)
  patch = sanitize.computeSanitizeSavePatch(state, { ...base, rules: edited })
  assert.equal(patch.sanitizeFingerprintRules.length, 2)
  assert.equal(patch.sanitizeFingerprintRules[0].pattern, 'new')
  assert.equal('roles' in patch.sanitizeFingerprintRules[0], false)
  assert.deepEqual(patch.sanitizeFingerprintRules[1].roles, ['system', 'user'])

  // 恢复默认词表 -> null
  patch = sanitize.computeSanitizeSavePatch(state, { ...base, rules: [], restoreRules: true })
  assert.deepEqual(patch, { sanitizeFingerprintRules: null })

  // 切到全部提供商 -> []
  patch = sanitize.computeSanitizeSavePatch(state, { ...base, scope: 'all', providers: [] })
  assert.deepEqual(patch, { sanitizeFingerprintProviders: [] })

  // 指定提供商改动 -> 数组（排序去重由服务端，客户端保持选中）
  patch = sanitize.computeSanitizeSavePatch(state, { ...base, providers: ['openai'] })
  assert.deepEqual(patch.sanitizeFingerprintProviders, ['openai'])

  // 顺序不同不算改动
  patch = sanitize.computeSanitizeSavePatch(state, { ...base, providers: ['workbuddy-intl', 'workbuddy'] })
  assert.equal(sanitize.sanitizePatchEmpty(patch), true)

  // 恢复默认范围 -> null
  patch = sanitize.computeSanitizeSavePatch(state, { ...base, restoreProviders: true })
  assert.deepEqual(patch, { sanitizeFingerprintProviders: null })

  // 组合：开关 + 恢复词表 + 恢复范围
  patch = sanitize.computeSanitizeSavePatch(state, {
    ...base, on: false, restoreRules: true, restoreProviders: true, rules: [], providers: [],
  })
  assert.deepEqual(patch, {
    sanitizeBlacklistFingerprints: false,
    sanitizeFingerprintRules: null,
    sanitizeFingerprintProviders: null,
  })
})

test('computeSanitizeSavePatch 对不可编辑旧后端只提交开关', () => {
  const old = sanitize.sanitizeStateFrom({ sanitizeBlacklistFingerprints: true }, sanitize.INITIAL_SANITIZE)
  const draft = sanitize.initialSanitizeDraft(old)
  assert.deepEqual(sanitize.computeSanitizeSavePatch(old, { ...draft, on: false }), { sanitizeBlacklistFingerprints: false })
  assert.equal(sanitize.sanitizePatchEmpty(sanitize.computeSanitizeSavePatch(old, draft)), true)
})

test('sanitizeDraftError 拦住空提供商与非法规则', () => {
  const state = sanitizeReady()
  const draft = sanitize.initialSanitizeDraft(state)
  assert.equal(sanitize.sanitizeDraftError(draft, state), '')
  assert.notEqual(sanitize.sanitizeDraftError({ ...draft, providers: [] }, state), '')
  assert.equal(sanitize.sanitizeDraftError({ ...draft, providers: [], restoreProviders: true }, state), '', '恢复默认时允许暂空')
  assert.notEqual(sanitize.sanitizeDraftError({
    ...draft,
    rules: [{ ...draft.rules[0], name: '' }],
  }, state), '')
  assert.notEqual(sanitize.sanitizeDraftError({
    ...draft,
    rules: Array.from({ length: 201 }, (_, i) => ({ ...draft.rules[0], id: `r-${i}` })),
  }, state), '')
})

test('isDefaultRulesLabel / sanitizeProvidersDefault 口径', () => {
  const state = sanitizeReady({ customRules: true })
  const draft = sanitize.initialSanitizeDraft(state)
  assert.equal(sanitize.isDefaultRulesLabel(state, draft), false, 'customRules=true 时即便内容同默认也标自定义')
  assert.equal(sanitize.isDefaultRulesLabel(state, { ...draft, restoreRules: true }), true)
  assert.deepEqual(sanitize.sanitizeProvidersDefault(state), ['workbuddy', 'workbuddy-intl'])
  const missingDefaults = sanitizeReady({ defaultProviders: ['workbuddy', 'removed-provider'] })
  assert.deepEqual(sanitize.sanitizeProvidersDefault(missingDefaults), ['workbuddy'])
})
