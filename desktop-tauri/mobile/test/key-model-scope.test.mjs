// N-12 网关 Key 模型范围（白/黑名单）纯逻辑单测。
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  buildModelCandidates,
  canonicalModelSelection,
  filterModelCandidates,
  modelScopeCounts,
  normalizeListMode,
} from '../src/core/key-model-scope.ts'

const TABLE = {
  openai: ['gpt-4o', 'GPT-4.1'],
  anthropic: ['claude-sonnet', 'claude-opus'],
  gemini: ['gemini-2.5-pro'],
}

test('key_model_scope_candidates_provider_scope', async t => {
  await t.test('不选提供商时列出全部模型、去重并排序', () => {
    const options = buildModelCandidates(TABLE, [], 'allow', [])
    assert.deepEqual(options.map(o => o.value), [
      'claude-opus', 'claude-sonnet', 'gemini-2.5-pro', 'GPT-4.1', 'gpt-4o',
    ])
    assert.ok(options.every(o => !o.removed))
  })

  await t.test('提供商白名单生效时只列所选提供商的模型', () => {
    const options = buildModelCandidates(TABLE, ['anthropic'], 'allow', [])
    assert.deepEqual(options.map(o => o.value), ['claude-opus', 'claude-sonnet'])
  })

  await t.test('提供商黑名单生效时排除所选提供商', () => {
    const options = buildModelCandidates(TABLE, ['openai'], 'deny', [])
    assert.deepEqual(options.map(o => o.value), ['claude-opus', 'claude-sonnet', 'gemini-2.5-pro'])
  })

  await t.test('历史选中项不在可用清单时保留并标记 removed', () => {
    const options = buildModelCandidates(TABLE, ['openai'], 'allow', ['claude-opus', 'missing-model'])
    assert.deepEqual(options.map(o => [o.value, o.removed]), [
      ['claude-opus', true], ['GPT-4.1', false], ['gpt-4o', false], ['missing-model', true],
    ])
  })

  await t.test('大小写不敏感去重：已选值与可用清单同项只出现一次', () => {
    const options = buildModelCandidates(TABLE, [], 'allow', ['GPT-4O', 'gpt-4.1'])
    assert.equal(options.length, 5)
    const ids = options.map(o => o.value.toLowerCase())
    assert.equal(new Set(ids).size, 5)
  })
})

test('key_model_scope_selection_helpers', async t => {
  await t.test('canonicalModelSelection 统一大小写并保持候选顺序', () => {
    const options = buildModelCandidates(TABLE, [], 'allow', [])
    assert.deepEqual(canonicalModelSelection(['gpt-4o', 'CLAUDE-OPUS'], options), ['claude-opus', 'gpt-4o'])
  })

  await t.test('canonicalModelSelection 保留已移除的历史项', () => {
    const options = buildModelCandidates(TABLE, [], 'allow', ['legacy-model'])
    assert.deepEqual(canonicalModelSelection(['legacy-model'], options), ['legacy-model'])
  })

  await t.test('filterModelCandidates 大小写不敏感搜索', () => {
    const options = buildModelCandidates(TABLE, [], 'allow', [])
    assert.deepEqual(filterModelCandidates(options, 'CLAUDE').map(o => o.value), ['claude-opus', 'claude-sonnet'])
    assert.equal(filterModelCandidates(options, '  ').length, options.length)
    assert.equal(filterModelCandidates(options, 'no-such').length, 0)
  })

  await t.test('modelScopeCounts 统计已选与已移除数量', () => {
    const options = buildModelCandidates(TABLE, ['openai'], 'allow', ['claude-opus'])
    const counts = modelScopeCounts(options, ['claude-opus', 'gpt-4o', 'ghost'])
    assert.equal(counts.available, 3)
    assert.equal(counts.selected, 2)
    assert.equal(counts.removed, 1)
  })

  await t.test('normalizeListMode 只认 deny，其余回落 allow', () => {
    assert.equal(normalizeListMode('deny'), 'deny')
    assert.equal(normalizeListMode('allow'), 'allow')
    assert.equal(normalizeListMode(undefined), 'allow')
    assert.equal(normalizeListMode('weird'), 'allow')
  })

  await t.test('空模型表 + 历史选中仍然可保存', () => {
    const options = buildModelCandidates({}, [], 'allow', ['m1'])
    assert.deepEqual(options, [{ value: 'm1', removed: true }])
    assert.deepEqual(canonicalModelSelection(['M1'], options), ['m1'])
  })
})
