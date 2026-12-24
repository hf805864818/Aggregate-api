import test from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'

register('./ts-resolve-hook.mjs', import.meta.url)
const logic = await import('../src/core/prompt-rules.ts')
const shared = await import('../../ui-shared/settings-prompt-types.ts')

const tr = (key, params = {}) => key.replace(/\{(\w+)\}/g, (_, name) => String(params[name] ?? `{${name}}`))
const limits = { maxRules: 200, maxConditions: 32, maxValues: 100, maxTextBytes: 1024 * 1024 }

function makeView(overrides = {}) {
  return {
    config: { rules: [], fallback: contentView('passthrough') },
    revision: 'rev-1',
    providers: [
      { id: 'workbuddy', label: 'WorkBuddy', gatewayNote: null, gatewayChars: 0, gatewayBlocks: null },
      { id: 'zcode', label: 'ZCode', gatewayNote: 'note', gatewayChars: 120, gatewayBlocks: { identity: 'id', stable: 'st', dynamic: 'dy' } },
    ],
    clients: [{ id: 'claude-code', label: 'Claude Code' }, { id: 'other', label: '未识别客户端' }],
    models: ['claude-haiku-4-5', 'gpt-5'],
    upstreamModels: ['deepseek-v4.1', 'claude-haiku-4-5'],
    maxRules: 200,
    maxConditions: 32,
    maxValues: 100,
    maxTextBytes: 1024 * 1024,
    configError: null,
    degradeActive: false,
    degradeUntilText: '',
    gateway: {},
    gatewayText: {},
    ...overrides,
  }
}

function contentView(mode = 'custom', overrides = {}) {
  return {
    mode,
    file: '',
    text: '',
    effectiveText: mode === 'passthrough' ? '' : 'builtin default',
    source: mode === 'passthrough' ? 'none' : 'builtin',
    lines: mode === 'passthrough' ? 0 : 1,
    fileError: null,
    ...overrides,
  }
}

function makeRule(overrides = {}) {
  return {
    id: 'prompt-1',
    name: '规则 1',
    enabled: true,
    logic: 'all',
    conditions: [{ id: 'condition-1', field: 'provider', op: 'is', values: ['workbuddy'] }],
    mode: 'custom',
    file: '',
    text: 'custom prompt',
    effectiveText: 'custom prompt',
    source: 'inline',
    lines: 1,
    fileError: null,
    ...overrides,
  }
}

test('captureActive matches desktop badge rules', async t => {
  await t.test('fallback non-passthrough captures even without rules', () => {
    assert.equal(logic.captureActive({ rules: [], fallback: contentView('custom') }), true)
    assert.equal(logic.captureActive({ rules: [], fallback: contentView('append') }), true)
  })

  await t.test('fallback passthrough only captures through an active rule', () => {
    const base = { rules: [], fallback: contentView('passthrough') }
    assert.equal(logic.captureActive(base), false)
    assert.equal(logic.captureActive({ ...base, rules: [makeRule()] }), true)
    assert.equal(logic.captureActive({ ...base, rules: [makeRule({ enabled: false })] }), false)
    assert.equal(logic.captureActive({ ...base, rules: [makeRule({ mode: 'passthrough' })] }), false)
    assert.equal(logic.captureActive({
      ...base,
      rules: [makeRule({ conditions: [{ id: 'c', field: 'provider', op: 'is', values: [] }] })],
    }), false)
  })
})

test('validatePromptRule blocks malformed drafts before PUT', async t => {
  await t.test('valid rule passes', () => {
    assert.equal(logic.validatePromptRule(makeRule(), limits), null)
  })

  await t.test('condition list and operator constraints', () => {
    assert.equal(logic.validatePromptRule(makeRule({ conditions: [] }), limits)?.code, 'ruleNoConditions')
    assert.equal(logic.validatePromptRule(makeRule({
      conditions: [{ id: 'c1', field: 'provider', op: 'contains', values: ['workbuddy'] }],
    }), limits)?.code, 'conditionOperatorInvalid')
    assert.equal(logic.validatePromptRule(makeRule({
      conditions: [{ id: 'c1', field: 'client', op: 'regex', values: ['claude'] }],
    }), limits)?.code, 'conditionOperatorInvalid')
    assert.equal(logic.validatePromptRule(makeRule({
      conditions: [{ id: 'c1', field: 'model', op: 'contains', values: ['claude'] }],
    }), limits), null)
    assert.equal(logic.validatePromptRule(makeRule({
      conditions: [{ id: 'c1', field: 'upstream_model', op: 'glob', values: ['deepseek-*'] }],
    }), limits), null)
  })

  await t.test('value constraints', () => {
    const withValue = value => makeRule({
      conditions: [{ id: 'c1', field: 'provider', op: 'is', values: [value] }],
    })
    assert.equal(logic.validatePromptRule(makeRule({
      conditions: [{ id: 'c1', field: 'provider', op: 'is', values: [] }],
    }), limits)?.code, 'conditionValueRequired')
    assert.equal(logic.validatePromptRule(makeRule({
      conditions: [{ id: 'c1', field: 'provider', op: 'is', values: ['  '] }],
    }), limits)?.code, 'conditionValueRequired')
    assert.equal(logic.validatePromptRule(withValue(' workbuddy'), limits)?.code, 'conditionValueWhitespace')
    assert.equal(logic.validatePromptRule(withValue('bad id!'), limits)?.code, 'conditionValueInvalid')
    assert.equal(logic.validatePromptRule(withValue('a'.repeat(257)), limits)?.code, 'conditionValueTooLong')
    assert.equal(logic.validatePromptRule(withValue('work\nbuddy'), limits)?.code, 'conditionValueControl')
    assert.equal(logic.validatePromptRule(makeRule({
      conditions: [{ id: 'c1', field: 'provider', op: 'is', values: ['workbuddy', 'workbuddy'] }],
    }), limits)?.code, 'conditionValueDuplicate')
    assert.equal(logic.validatePromptRule(makeRule({
      conditions: [{ id: 'c1', field: 'model', op: 'is', values: ['gpt-5', 'claude-haiku-4-5'] }],
    }), limits)?.code, 'conditionModelTooManyValues')
    assert.equal(logic.validatePromptRule(makeRule({
      conditions: [{ id: 'c1', field: 'provider', op: 'is', values: ['a', 'b', 'c'] }],
    }), { ...limits, maxValues: 2 })?.code, 'conditionTooManyValues')
  })

  await t.test('rule name, count and content limits', () => {
    assert.equal(logic.validatePromptRule(makeRule({ name: 'x'.repeat(81) }), limits)?.code, 'ruleNameTooLong')
    assert.equal(logic.validatePromptRule(makeRule({ name: 'a\nb' }), limits)?.code, 'ruleNameControl')
    assert.equal(logic.validatePromptRule(makeRule({ text: 'x'.repeat(100) }), { ...limits, maxTextBytes: 10 })?.code, 'promptTextTooLarge')
    assert.equal(logic.validatePromptRule(makeRule({ file: 'a\u0001b' }), limits)?.code, 'promptFileControl')
    assert.equal(logic.validatePromptRule(makeRule({ file: 'x'.repeat(4097) }), limits)?.code, 'promptFileTooLong')
    const manyConditions = Array.from({ length: 33 }, (_, index) => ({
      id: `c${index}`, field: 'provider', op: 'is', values: ['workbuddy'],
    }))
    assert.equal(logic.validatePromptRule(makeRule({ conditions: manyConditions }), limits)?.code, 'ruleTooManyConditions')
  })

  await t.test('config limits and duplicate rule ids', () => {
    const fallback = { mode: 'passthrough', file: '', text: '' }
    assert.equal(logic.validatePromptConfig({ rules: [makeRule()], fallback }, limits), null)
    assert.equal(logic.validatePromptConfig({ rules: [makeRule(), makeRule()], fallback }, limits)?.code, 'ruleIdInvalid')
    assert.equal(logic.validatePromptConfig({ rules: [makeRule()], fallback }, { ...limits, maxRules: 0 })?.code, 'ruleLimitReached')
  })

  await t.test('validation messages interpolate limits', () => {
    const message = logic.promptValidationMessage({ code: 'ruleNameTooLong', params: { max: 80 } }, tr)
    assert.equal(message, '规则名称最长 80 个字符')
  })
})

test('condition field change resets values and falls back to allowed operator', async t => {
  const provider = { id: 'c1', field: 'provider', op: 'is', values: ['workbuddy'] }
  const toModel = logic.changeConditionField(provider, 'model')
  assert.equal(toModel.field, 'model')
  assert.deepEqual(toModel.values, [])
  assert.equal(toModel.op, 'is')
  const regexModel = { id: 'c2', field: 'model', op: 'regex', values: ['^gpt'] }
  assert.equal(logic.changeConditionField(regexModel, 'provider').op, 'is')
  assert.equal(logic.changeConditionField(regexModel, 'upstream_model').op, 'regex')
  assert.deepEqual(shared.operators('provider'), ['is', 'is_not'])
  assert.deepEqual(shared.operators('model'), ['is', 'is_not', 'contains', 'not_contains', 'glob', 'regex'])
})

test('rule list mutations follow desktop ordering semantics', async t => {
  const a = makeRule({ id: 'a' })
  const b = makeRule({ id: 'b' })
  const c = makeRule({ id: 'c' })
  const rules = [a, b, c]
  assert.deepEqual(logic.moveRule(rules, 0, 1).map(rule => rule.id), ['b', 'a', 'c'])
  assert.deepEqual(logic.moveRule(rules, 2, 1).map(rule => rule.id), ['a', 'b', 'c'])
  assert.deepEqual(logic.moveRule(rules, 0, -1).map(rule => rule.id), ['a', 'b', 'c'])
  assert.deepEqual(rules.map(rule => rule.id), ['a', 'b', 'c'])
  assert.deepEqual(logic.appendRule(rules, makeRule({ id: 'd' })).map(rule => rule.id), ['a', 'b', 'c', 'd'])
  assert.deepEqual(logic.replaceRule(rules, { ...b, name: 'B2' }).map(rule => rule.name), ['规则 1', 'B2', '规则 1'])
  assert.deepEqual(logic.removeRule(rules, 'b').map(rule => rule.id), ['a', 'c'])
  assert.equal(logic.replaceRule(rules, { ...b, name: 'B2' })[1] !== b, true)
})

test('body draft preserves builtin default and source switching semantics', async t => {
  await t.test('untouched builtin body saves as empty inline override', () => {
    const original = contentView('custom', { effectiveText: 'DEFAULT', source: 'builtin' })
    const draft = logic.initialBodyDraft(original)
    assert.deepEqual(draft, { source: 'text', text: 'DEFAULT', file: '' })
    assert.deepEqual(logic.bodySavePayload(original, draft), { mode: 'custom', file: '', text: '' })
  })

  await t.test('edited builtin body becomes inline override', () => {
    const original = contentView('custom', { effectiveText: 'DEFAULT', source: 'builtin' })
    const draft = { ...logic.initialBodyDraft(original), text: 'DEFAULT plus' }
    assert.deepEqual(logic.bodySavePayload(original, draft), { mode: 'custom', file: '', text: 'DEFAULT plus' })
  })

  await t.test('inline text wins over file; switching source clears the other', () => {
    const withFile = contentView('append', { file: '/tmp/p.txt', effectiveText: 'FILE BODY', source: 'file' })
    assert.deepEqual(logic.initialBodyDraft(withFile), { source: 'file', text: 'FILE BODY', file: '/tmp/p.txt' })
    const toText = { source: 'text', text: 'NEW', file: '' }
    assert.deepEqual(logic.bodySavePayload(withFile, toText), { mode: 'append', file: '', text: 'NEW' })
    const inlineWithFile = contentView('custom', {
      file: '/tmp/p.txt', text: 'INLINE', effectiveText: 'INLINE', source: 'inline',
    })
    assert.deepEqual(logic.bodySavePayload(inlineWithFile, { source: 'text', text: 'INLINE', file: '/tmp/p.txt' }), {
      mode: 'custom', file: '/tmp/p.txt', text: 'INLINE',
    })
    assert.deepEqual(logic.bodySavePayload(inlineWithFile, { source: 'file', text: 'INLINE', file: '/tmp/p.txt' }), {
      mode: 'custom', file: '/tmp/p.txt', text: '',
    })
  })

  await t.test('passthrough does not prefill effective text and restore clears both', () => {
    const original = contentView('passthrough', { effectiveText: '' })
    assert.deepEqual(logic.initialBodyDraft(original), { source: 'text', text: '', file: '' })
    assert.deepEqual(logic.bodySavePayload(contentView('custom', { text: 'OLD' }), logic.emptyBodyDraft()), {
      mode: 'custom', file: '', text: '',
    })
  })
})

test('gateway helper follows desktop partial override contract', async t => {
  const blocks = { identity: 'ID', stable: 'ST', dynamic: 'DY' }
  const view = makeView({
    providers: [
      { id: 'plain', label: 'Plain', gatewayNote: null, gatewayChars: null, gatewayBlocks: null },
      { id: 'note-only', label: 'Note only', gatewayNote: 'n', gatewayChars: 10, gatewayBlocks: null },
      { id: 'zcode', label: 'ZCode', gatewayNote: 'n', gatewayChars: 120, gatewayBlocks: blocks },
    ],
    gateway: { zcode: false },
    gatewayText: {
      zcode: { identity: 'CUSTOM ID', stable: '', dynamic: 'DY2' },
      plain: { stable: 'LEGACY' },
    },
  })
  assert.deepEqual(logic.gatewayOptions(view).map(option => option.id), ['plain', 'note-only', 'zcode'])
  assert.equal(logic.gatewayEnabled(view, 'zcode'), false)
  assert.equal(logic.gatewayEnabled(view, 'plain'), true)
  assert.equal(logic.gatewayOverrideCount(view, 'zcode'), 2)
  assert.equal(logic.gatewayOverrideCount(view, 'plain'), 1)
  assert.deepEqual(logic.gatewayInitialDraft(blocks, { identity: 'CUSTOM ID' }), {
    identity: 'CUSTOM ID', stable: 'ST', dynamic: 'DY',
  })
  assert.deepEqual(logic.gatewayInitialDraft(blocks, undefined), blocks)
  assert.deepEqual(logic.gatewaySavePayload(blocks, { identity: 'CUSTOM ID', stable: 'ST', dynamic: 'DY2' }), {
    identity: 'CUSTOM ID', stable: '', dynamic: 'DY2',
  })
})

test('tester sample defaults, candidates and preview summaries', async t => {
  const view = makeView()
  assert.deepEqual(logic.defaultSample(view), {
    provider: 'workbuddy', client: 'claude-code', model: 'claude-haiku-4-5', upstreamModel: '',
  })
  assert.deepEqual(logic.modelCandidates(view, 'model'), ['claude-haiku-4-5', 'gpt-5'])
  assert.deepEqual(logic.modelCandidates(view, 'upstream_model'), ['deepseek-v4.1', 'claude-haiku-4-5'])
  const hit = logic.previewSummary({ ruleId: 'r1', index: 1, name: 'Haiku', mode: 'append', upstreamModel: 'deepseek-v4.1' }, tr)
  assert.equal(hit, '命中规则：Haiku（第 2 条）· 追加')
  const miss = logic.previewSummary({ ruleId: null, index: null, name: null, mode: 'passthrough' }, tr)
  assert.equal(miss, '未命中任何规则 · 采用兜底（透传）')
  assert.equal(logic.resolvedUpstream({ ruleId: null, index: null, name: null, mode: 'custom', upstreamModel: 'deepseek-v4.1' }, {
    provider: 'workbuddy', client: 'claude-code', model: 'claude-haiku-4-5', upstreamModel: '',
  }), 'deepseek-v4.1')
  assert.equal(logic.resolvedUpstream({ ruleId: null, index: null, name: null, mode: 'custom', upstreamModel: 'gpt-5' }, {
    provider: 'workbuddy', client: 'claude-code', model: 'gpt-5', upstreamModel: '',
  }), '')
})

test('shared conditionText, labels and configPayload strip view fields', async t => {
  const view = makeView()
  const condition = { id: 'c1', field: 'client', op: 'is_not', values: ['claude-code', 'other'] }
  assert.equal(shared.conditionText(condition, view, tr), '客户端 不是 Claude Code、未识别客户端')
  assert.equal(shared.modeLabel('custom', tr), '替换')
  assert.equal(shared.modeLabel('append', tr), '追加')
  assert.equal(shared.modeLabel('passthrough', tr), '透传')
  assert.equal(shared.sourceLabel(contentView('custom', { source: 'builtin', lines: 3 }), tr), '内置默认 · 3 行')
  assert.equal(shared.sourceLabel(contentView('passthrough'), tr), '原样出站')
  const rule = makeRule()
  const payload = shared.configPayload({ rules: [rule], fallback: contentView('custom') })
  assert.deepEqual(Object.keys(payload.fallback).sort(), ['file', 'mode', 'text'])
  assert.deepEqual(Object.keys(payload.rules[0]).sort(), ['conditions', 'enabled', 'file', 'id', 'logic', 'mode', 'name', 'text'])
  assert.equal('effectiveText' in payload.rules[0], false)
  assert.equal('source' in payload.fallback, false)
  assert.notEqual(payload.rules[0].conditions, rule.conditions)
  const blank = shared.blankRule(tr)
  assert.equal(blank.name, '新规则')
  assert.equal(blank.logic, 'all')
  assert.equal(blank.mode, 'custom')
  assert.deepEqual(blank.conditions[0], { id: blank.conditions[0].id, field: 'provider', op: 'is', values: [] })
  assert.match(blank.id, /^prompt-[0-9a-f]{24}$/)
})


test('conditionSummaryText keeps long provider lists compact and preserves full conditionText', () => {
  const many = Array.from({ length: 10 }, (_, index) => ({ id: `p${index}`, label: `Provider ${index}`, gatewayNote: null, gatewayChars: 0, gatewayBlocks: null }))
  const view = makeView({ providers: many })
  const condition = { id: 'c-many', field: 'provider', op: 'is', values: many.slice(0, 8).map(item => item.id) }
  const summary = logic.conditionSummaryText(condition, view, tr, 3)
  assert.equal(summary, '提供商 是 Provider 0、Provider 1、Provider 2… · 共 8 个')
  assert.equal(shared.conditionText(condition, view, tr), '提供商 是 Provider 0、Provider 1、Provider 2、Provider 3、Provider 4、Provider 5、Provider 6、Provider 7')
  assert.equal(logic.conditionSummaryText({ ...condition, values: many.slice(0, 2).map(item => item.id) }, view, tr, 3), '提供商 是 Provider 0、Provider 1')
  assert.equal(logic.hiddenConditionCount([1, 2, 3, 4].map(id => ({ id: String(id), field: 'provider', op: 'is', values: ['p0'] }))), 2)
})
