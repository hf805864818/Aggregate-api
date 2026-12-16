// 手机端模型批量操作 / 未挂载映射清理 / 模型单条删除边界纯逻辑单测（G-11 S-98 / S-101 / N-10）。
// 跑法：node --test desktop-tauri/mobile/test/models-batch.test.mjs

import test from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'

register('./ts-resolve-hook.mjs', import.meta.url)
const logic = await import('../src/core/models-batch.ts')

const model = (provider, id, extra = {}) => ({ provider, id, name: id, ...extra })

test('models_batch_selection_across_pages', () => {
  const all = [
    model('openai', 'gpt-4o'),
    model('openai', 'gpt-4.1'),
    model('custom-1', 'claude'),
    model('anthropic', 'claude'),
  ]
  // 桌面端「全选当前筛选」覆盖完整筛选结果，不是当前页切片
  const filtered = all.slice(0, 3)
  let selected = new Set()
  selected = logic.toggleModelSelection(selected, logic.modelRowKey(filtered[0]))
  assert.equal(selected.size, 1)
  assert.equal(logic.someModelsSelected(filtered, selected), true)
  assert.equal(logic.allModelsSelected(filtered, selected), false)
  selected = logic.selectAllModels(filtered, selected, true)
  assert.equal(selected.size, 3)
  assert.equal(logic.allModelsSelected(filtered, selected), true)
  assert.deepEqual(logic.selectedModelsOf(all, selected).map(m => logic.modelRowKey(m)), [
    'openai\u0001gpt-4o',
    'openai\u0001gpt-4.1',
    'custom-1\u0001claude',
  ])
  // 同名模型不同提供商是两个选区（行键带 provider）
  assert.equal(selected.has(logic.modelRowKey(all[3])), false)
  // 筛选外选区计数
  assert.equal(logic.hiddenSelectedCount(all.slice(0, 1), selected), 2)
  // 取消全选只移除当前筛选内
  selected = logic.selectAllModels(filtered.slice(0, 1), selected, false)
  assert.equal(selected.size, 2)
  assert.equal(logic.allModelsSelected(filtered, selected), false)
  // toggle 显式 pick 参数
  const toggled = logic.toggleModelSelection(new Set(['a']), 'a', false)
  assert.equal(toggled.has('a'), false)
  assert.equal(logic.toggleModelSelection(new Set(), 'x', true).has('x'), true)
})

test('models_batch_actions_and_removable_boundary', () => {
  const builtin = model('openai', 'gpt-4o', { source: 'catalog' })
  const manual = model('openai', 'my-model', { source: 'manual' })
  const custom = model('custom-1', 'claude', { source: 'custom' })
  assert.equal(logic.isCustomModel(builtin), false)
  assert.equal(logic.isCustomModel(custom), true)
  assert.equal(logic.isRemovableModel(builtin), false)
  assert.equal(logic.isRemovableModel(manual), true)
  assert.equal(logic.isRemovableModel(custom), true)
  assert.deepEqual(logic.availableModelBatchActions([builtin, manual]), ['enable', 'disable', 'reasoning', 'delete'])
  assert.deepEqual(logic.availableModelBatchActions([manual, custom]), ['enable', 'disable', 'reasoning', 'protocol', 'delete'])
  const planDelete = logic.planModelBatch([builtin, manual, custom], 'delete')
  assert.deepEqual(planDelete.runnable.map(logic.modelRowKey), [logic.modelRowKey(manual), logic.modelRowKey(custom)])
  assert.deepEqual(planDelete.skipped.map(item => item.reason), ['not_removable'])
  const planProtocol = logic.planModelBatch([builtin, manual, custom], 'protocol')
  assert.deepEqual(planProtocol.runnable.map(logic.modelRowKey), [logic.modelRowKey(custom)])
  assert.deepEqual(planProtocol.skipped.map(item => item.reason), ['not_custom', 'not_custom'])
})

test('models_batch_bindings_and_conflict_detection', () => {
  const a = model('openai', 'gpt-a', { aliases: ['shared', 'a-only'] })
  const b = model('openai', 'gpt-b', { aliases: ['shared'] })
  const mappings = [
    { alias: 'gpt-a', target: 'gpt-a', provider: 'openai', enabled: true, isDefault: true },
    { alias: 'shared', target: 'gpt-a', provider: 'openai', enabled: false, reasoning: 'high' },
    { alias: 'a-only', target: 'gpt-a', provider: 'openai', enabled: true },
    { alias: 'shared', target: 'gpt-b', provider: 'openai', enabled: true },
    { alias: 'legacy', target: 'gpt-a' },
    { alias: 'other', target: 'gpt-a', provider: 'anthropic', enabled: true },
  ]
  const bindings = logic.modelBindingsOf(a, mappings)
  assert.deepEqual(bindings.map(item => `${item.alias}>${item.target}:${item.isDefault ? 'default' : 'alias'}:${item.enabled}`), [
    'gpt-a>gpt-a:default:true',
    'shared>gpt-a:alias:false',
    'a-only>gpt-a:alias:true',
    'legacy>gpt-a:alias:true',
  ])
  assert.equal(bindings.find(item => item.alias === 'shared').reasoning, 'high')
  // 默认绑定 enabled 取模型 enabled 与默认映射 enabled 的交集
  assert.equal(logic.modelBindingsOf({ ...a, enabled: false }, mappings)[0].enabled, false)
  assert.equal(logic.modelBindingsOf(a, [{ alias: 'gpt-a', target: 'gpt-a', provider: 'openai', enabled: false }])[0].enabled, false)

  // 同一提供商的同名别名被两个选中模型持有 → 批量启用拒绝
  const conflict = logic.validateModelBatch([a, b], 'enable', { mappings })
  assert.equal(conflict.ok, false)
  assert.equal(conflict.code, 'binding_conflict')
  assert.equal(conflict.params.id, 'shared')
  // 不同提供商同名别名允许
  const c = model('anthropic', 'claude-x')
  assert.equal(logic.validateModelBatch([a, c], 'enable', { mappings }).ok, true)
  // 只选了无冲突的那个
  assert.equal(logic.validateModelBatch([b], 'enable', { mappings }).ok, true)

  // 自定义提供商映射并入统一列表后也能参与绑定 / 冲突检查
  const merged = logic.collectBatchMappings(
    [{ alias: 'shared', target: 'builtin-x', provider: 'openai' }],
    [{ id: 'custom-1', mappings: [{ alias: 'shared', target: 'claude', enabled: true }] }],
  )
  assert.ok(merged.some(item => item.provider === 'custom-1' && item.alias === 'shared' && item.target === 'claude'))
  assert.equal(logic.modelBindingsOf(model('custom-1', 'claude'), merged).some(item => item.alias === 'shared'), true)
})

test('models_batch_validation_rules', () => {
  const builtin = model('openai', 'gpt-4o')
  const custom = model('custom-1', 'claude')
  const manual = model('openai', 'mine', { source: 'manual' })
  assert.equal(logic.validateModelBatch([], 'enable').ok, false)
  assert.equal(logic.validateModelBatch([], 'enable').code, 'empty')

  // reasoning：声明了档位却不在共同交集内 → 拒绝；不覆盖（空）永远允许
  const r1 = model('openai', 'm1', { reasoningLevels: ['low', 'high'] })
  const r2 = model('openai', 'm2', { reasoningLevels: ['HIGH', 'medium'] })
  assert.deepEqual(logic.commonReasoningChoices([r1, r2]), ['high'])
  assert.equal(logic.validateModelBatch([r1, r2], 'reasoning', { reasoning: 'high' }).ok, true)
  assert.equal(logic.validateModelBatch([r1, r2], 'reasoning', { reasoning: 'HIGH' }).ok, true)
  const bad = logic.validateModelBatch([r1, r2], 'reasoning', { reasoning: 'medium' })
  assert.equal(bad.ok, false)
  assert.equal(bad.code, 'reasoning_incompatible')
  assert.equal(logic.validateModelBatch([r1, r2], 'reasoning', { reasoning: '' }).ok, true)
  assert.equal(logic.validateModelBatch([r1, r2], 'reasoning', { reasoning: null }).ok, true)
  // 未声明档位的模型不限制候选，回落到全局 / 标准档位
  assert.deepEqual(logic.commonReasoningChoices([builtin], ['low', 'high']), ['low', 'high'])
  assert.deepEqual(logic.commonReasoningChoices([builtin], null), ['minimal', 'low', 'medium', 'high', 'xhigh'])
  assert.deepEqual(logic.commonReasoningChoices([r1, builtin]), ['low', 'high'])

  // protocol：只允许自定义提供商模型 + 合法协议值
  const noCustom = logic.validateModelBatch([builtin, manual], 'protocol', { protocol: 'anthropic' })
  assert.equal(noCustom.ok, false)
  assert.equal(noCustom.code, 'protocol_no_custom')
  assert.equal(logic.validateModelBatch([builtin, custom], 'protocol', { protocol: 'anthropic' }).ok, true)
  assert.equal(logic.validateModelBatch([custom], 'protocol', { protocol: '' }).ok, true)
  const invalid = logic.validateModelBatch([custom], 'protocol', { protocol: 'bogus-proto' })
  assert.equal(invalid.ok, false)
  assert.equal(invalid.code, 'protocol_invalid')

  // delete：至少一个可删模型；否则拒绝
  const none = logic.validateModelBatch([builtin], 'delete')
  assert.equal(none.ok, false)
  assert.equal(none.code, 'delete_none_removable')
  assert.equal(logic.validateModelBatch([builtin, manual], 'delete').ok, true)
  assert.equal(logic.validateModelBatch([builtin, custom], 'delete').ok, true)
})

test('models_batch_runner_counts_and_continues_on_failure', async () => {
  const builtin = model('openai', 'gpt-4o')
  const manual = model('openai', 'mine', { source: 'manual' })
  const custom = model('custom-1', 'claude')
  const calls = []
  const outcome = await logic.runModelBatch([builtin, manual, custom], 'delete', async m => {
    calls.push(m.id)
    if (m.id === 'mine') throw new Error('boom-1')
    if (m.id === 'claude') throw new Error('boom-2')
  })
  assert.deepEqual(calls, ['mine', 'claude'])
  assert.deepEqual(outcome, { ok: 0, failed: 2, skipped: 1, firstError: 'boom-1' })

  const okOutcome = await logic.runModelBatch([builtin, manual, custom], 'protocol', async m => {
    calls.push(`proto:${m.id}`)
  })
  assert.deepEqual(okOutcome, { ok: 1, failed: 0, skipped: 2, firstError: '' })
  assert.ok(calls.includes('proto:claude'))

  const enableOutcome = await logic.runModelBatch([builtin, custom], 'enable', async () => {})
  assert.deepEqual(enableOutcome, { ok: 2, failed: 0, skipped: 0, firstError: '' })
})

test('models_batch_dangling_mappings', async () => {
  const mappings = [
    { alias: 'z', target: 'z', provider: 'openai', dangling: true, carried: false, isDefault: true },
    { alias: 'a', target: 'target-a', provider: 'openai', dangling: true, carried: true },
    { alias: 'm', target: 'm', provider: 'anthropic', dangling: true, carried: false },
    { alias: 'live', target: 'gpt-4o', provider: 'openai', dangling: false },
    { alias: '  ', target: 'x', provider: 'openai', dangling: true },
    { alias: 'b', target: 't', provider: 'custom-1', dangling: true, carried: true },
  ]
  const dangling = logic.danglingMappings(mappings)
  assert.deepEqual(dangling.map(item => `${item.provider}:${item.alias}`), [
    'anthropic:m',
    'custom-1:b',
    'openai:a',
    'openai:z',
  ])
  const z = dangling.find(item => item.alias === 'z')
  assert.equal(logic.isDanglingDefault(z), true)
  assert.equal(logic.danglingState(z), 'offline')
  const a = dangling.find(item => item.alias === 'a')
  assert.equal(logic.isDanglingDefault(a), false)
  assert.equal(logic.danglingState(a), 'unattached')
  // 三元组精确定位同名的多条映射
  assert.notEqual(
    logic.danglingMappingKey({ provider: 'openai', alias: 'x', target: 'y' }),
    logic.danglingMappingKey({ provider: 'openai', alias: 'x', target: 'z' }),
  )

  const removedKeys = []
  const outcome = await logic.removeDanglingMappings(dangling, async item => {
    if (item.alias === 'a') throw new Error('first-failure')
    removedKeys.push(logic.danglingMappingKey(item))
  })
  assert.equal(outcome.removed, 3)
  assert.equal(outcome.failed, 1)
  assert.equal(outcome.firstError, 'first-failure')
  assert.equal(removedKeys.length, 3)
  assert.equal(outcome.removed + outcome.failed, dangling.length)
  // 空列表是安全的 no-op
  assert.deepEqual(await logic.removeDanglingMappings(null, async () => {}), { removed: 0, failed: 0, firstError: '' })
})
