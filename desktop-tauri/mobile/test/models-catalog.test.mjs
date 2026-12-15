// 手机端模型管理增强（N-09 / N-10）纯逻辑单测。
// 跑法：node --test desktop-tauri/mobile/test/models-catalog.test.mjs

import test from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'

register('./ts-resolve-hook.mjs', import.meta.url)
const logic = await import('../src/core/models-catalog.ts')

test('models_catalog', async t => {
  await t.test('dedupeModelIds 去空白、忽略大小写保序去重', () => {
    assert.deepEqual(logic.dedupeModelIds([' GPT-4o ', 'gpt-4o', 'claude/opus', '', null, 'Claude/Opus']), ['GPT-4o', 'claude/opus'])
    assert.deepEqual(logic.dedupeModelIds(null), [])
  })

  await t.test('managedModelsOfProvider 收集别名并忽略自映射', () => {
    const provider = {
      id: 'custom-1',
      models: [{ id: 'gpt-4o' }, { id: 'gpt-4o' }, { id: '  ' }, { id: 'claude' }],
      mappings: [
        { alias: 'gpt-4o', target: 'gpt-4o' },
        { alias: 'chat', target: 'gpt-4o' },
        { alias: 'CHAT', target: 'GPT-4O' },
        { alias: 'opus', target: 'claude' },
      ],
    }
    assert.deepEqual(logic.managedModelsOfProvider(provider), [
      { id: 'gpt-4o', aliases: ['chat'] },
      { id: 'claude', aliases: ['opus'] },
    ])
  })

  await t.test('diffCustomProviderModels：未添加/已添加/已失效，上游空列表不标失效', () => {
    const local = [{ id: 'a', aliases: [] }, { id: 'b', aliases: [] }]
    const diff = logic.diffCustomProviderModels(['A', 'c', 'C', ' d '], local)
    assert.deepEqual(diff.unadded, ['c', 'd'])
    assert.deepEqual(diff.added, ['A'])
    assert.deepEqual(diff.stale.map(item => item.id), ['b'])
    assert.deepEqual(diff.rows.map(row => `${row.kind}:${row.id}`), ['unadded:c', 'unadded:d', 'stale:b', 'added:A'])
    const empty = logic.diffCustomProviderModels([], local)
    assert.deepEqual(empty.stale, [])
    assert.deepEqual(empty.unadded, [])
    assert.deepEqual(empty.added, [])
  })

  await t.test('filterCustomDiffRows 按页签与关键词过滤', () => {
    const diff = logic.diffCustomProviderModels(['new-model', 'kept'], [{ id: 'kept', aliases: [] }, { id: 'old', aliases: [] }])
    assert.deepEqual(logic.filterCustomDiffRows(diff.rows, 'unadded', '').map(row => row.id), ['new-model'])
    assert.deepEqual(logic.filterCustomDiffRows(diff.rows, 'stale', 'OL').map(row => row.id), ['old'])
    assert.deepEqual(logic.filterCustomDiffRows(diff.rows, 'all', 'kept').map(row => row.id), ['kept'])
  })

  await t.test('customProviderDraft 合并旧版同名映射并保留能力/协议', () => {
    const draft = logic.customProviderDraft({
      id: 'custom-1',
      models: [
        { id: 'm1', enabled: true, reasoning: '', protocol: 'responses', capabilities: { maxInputTokens: 128000, supportsToolCall: true, reasoningLevels: ['low', 'high'] } },
        { id: 'm2', enabled: true },
      ],
      mappings: [
        { alias: 'm1', target: 'm1', enabled: false, reasoning: 'high' },
        { alias: 'm1', target: 'm1', enabled: true, reasoning: 'low' },
        { alias: 'alias2', target: 'm2', enabled: true },
      ],
    })
    const m1 = draft.models.find(item => item.id === 'm1')
    assert.equal(m1.enabled, false)
    assert.equal(m1.reasoning, 'high')
    assert.equal(m1.protocol, 'responses')
    assert.deepEqual(m1.capabilities, { maxInputTokens: 128000, supportsToolCall: true, reasoningLevels: ['low', 'high'] })
    assert.deepEqual(draft.mappings.map(item => `${item.alias}->${item.target}`), ['alias2->m2'])
  })

  await t.test('importCustomModels 跳过已有模型，绑定冲突时抛错', () => {
    const draft = { models: [{ id: 'existing', enabled: true, reasoning: '' }], mappings: [] }
    const result = logic.importCustomModels(draft, ['existing', 'new-a', 'new-b', 'NEW-A'])
    assert.equal(result.added, 2)
    assert.equal(result.skipped, 2)
    assert.deepEqual(result.draft.models.map(item => item.id), ['existing', 'new-a', 'new-b'])
    assert.throws(
      () => logic.importCustomModels({
        models: [{ id: 'x', enabled: true, reasoning: '' }],
        mappings: [{ alias: 'other', target: 'x', enabled: true, reasoning: '' }],
      }, ['other']),
      /model_binding_conflict:other/,
    )
  })

  await t.test('removeCustomModels 连带删除映射并返回计数', () => {
    const draft = {
      models: [{ id: 'a', enabled: true, reasoning: '' }, { id: 'b', enabled: true, reasoning: '' }],
      mappings: [{ alias: 'alias-b', target: 'b', enabled: true, reasoning: '' }, { alias: 'alias-a', target: 'a', enabled: true, reasoning: '' }],
    }
    const result = logic.removeCustomModels(draft, ['B', 'missing'])
    assert.equal(result.removed, 1)
    assert.equal(result.removedMappings, 1)
    assert.deepEqual(result.draft.models.map(item => item.id), ['a'])
    assert.deepEqual(result.draft.mappings.map(item => item.alias), ['alias-a'])
  })

  await t.test('patchCustomModel 改启停/等级/协议/能力，清空能力删键', () => {
    const draft = { models: [{ id: 'm1', enabled: true, reasoning: '', capabilities: { supportsImages: true, maxInputTokens: 1000 } }], mappings: [] }
    const next = logic.patchCustomModel(draft, 'M1', {
      reasoning: 'medium',
      protocol: 'gemini',
      capabilities: { supportsImages: null, supportsToolCall: true },
    })
    const model = next.models[0]
    assert.equal(model.reasoning, 'medium')
    assert.equal(model.protocol, 'gemini')
    assert.deepEqual(model.capabilities, { supportsToolCall: true, maxInputTokens: 1000 })
    const cleared = logic.patchCustomModel(next, 'm1', { protocol: null })
    assert.equal(cleared.models[0].protocol, undefined)
    assert.throws(() => logic.patchCustomModel(draft, 'nope', { enabled: false }), /model_not_found/)
  })

  await t.test('setCustomBinding 与 removeCustomMapping：默认绑定/别名/冲突', () => {
    const draft = {
      models: [{ id: 'm1', enabled: true, reasoning: '' }, { id: 'm2', enabled: true, reasoning: '' }],
      mappings: [{ alias: 'shared', target: 'm2', enabled: true, reasoning: '' }],
    }
    const updated = logic.setCustomBinding(draft, 'm1', 'm1', { reasoning: 'high', enabled: false })
    assert.equal(updated.models[0].reasoning, 'high')
    assert.equal(updated.models[0].enabled, false)
    assert.throws(() => logic.setCustomBinding(draft, 'shared', 'm1', { create: true }), /binding_conflict/)
    assert.throws(() => logic.setCustomBinding(draft, 'm2', 'm2', { create: true }), /binding_exists/)
    const added = logic.setCustomBinding(draft, 'fast', 'm1', { create: true })
    assert.deepEqual(added.mappings.find(item => item.alias === 'fast'), { alias: 'fast', target: 'm1', enabled: true, reasoning: '' })
    assert.throws(() => logic.setCustomBinding(added, 'shared', 'm1', { enabled: true }), /binding_conflict:shared/)
    const disabled = logic.setCustomBinding(added, 'shared', 'm2', { enabled: false })
    const switched = logic.setCustomBinding(disabled, 'shared', 'm1', { enabled: true })
    assert.equal(switched.mappings.find(item => item.alias === 'shared' && item.target === 'm1').enabled, true)
    assert.equal(switched.mappings.find(item => item.alias === 'shared' && item.target === 'm2').enabled, false)
    assert.throws(() => logic.removeCustomMapping(draft, 'm1', 'm1'), /default_binding_undeletable/)
    const removed = logic.removeCustomMapping(draft, 'shared', 'm2')
    assert.equal(removed.mappings.length, 0)
  })

  await t.test('buildFetchRows 状态判定 / 筛选 / 未获取置顶', () => {
    const providers = [
      { provider: 'p1', providerLabel: 'One', count: 0, source: 'none', refreshedAt: 0 },
      { provider: 'p2', providerLabel: 'Two', count: 3, source: 'remote', refreshedAt: 111 },
      { provider: 'p3', providerLabel: 'Three', count: 2, source: 'builtin', refreshedAt: 0 },
    ]
    const results = [
      { provider: 'p2', status: 'failed', message: 'boom', refreshedAt: 222 },
      { provider: 'p3', status: 'refreshed', count: 5, refreshedAt: 333 },
    ]
    const rows = logic.buildFetchRows(providers, results, { keyword: '', filter: 'all' })
    assert.deepEqual(rows.map(row => `${row.provider}:${row.state}`), ['p1:unfetched', 'p2:failed', 'p3:fetched'])
    assert.equal(logic.fetchSummary(rows).failed, 1)
    assert.equal(logic.fetchSummary(rows).done, 1)
    assert.equal(logic.fetchSummary(rows).unfetched, 1)
    assert.deepEqual(logic.buildFetchRows(providers, results, { filter: 'failed' }).map(row => row.provider), ['p2'])
    assert.deepEqual(logic.buildFetchRows(providers, results, { keyword: 'thr' }).map(row => row.provider), ['p3'])
    const merged = logic.mergeFetchResults(results, [{ provider: 'p2', status: 'refreshed', count: 4, refreshedAt: 444 }])
    assert.equal(merged.find(item => item.provider === 'p2').status, 'refreshed')
    assert.equal(merged.length, 2)
  })

  await t.test('buildProviderRail 统计内置/自定义数量与待获取标记', () => {
    const rail = logic.buildProviderRail(
      [{ provider: 'p1', providerLabel: 'One', count: 0, source: 'none' }, { provider: 'p2', providerLabel: 'Two', count: 2, source: 'builtin' }],
      [{ id: 'custom-1', name: 'Mine', baseUrl: 'https://x', models: [{ id: 'a' }] }, { id: 'custom-2', name: 'Empty', models: [] }],
      [{ id: 'a', provider: 'p2' }, { id: 'b', provider: 'p2' }, { id: 'c', provider: 'custom-1' }],
    )
    assert.deepEqual(rail.builtin.map(item => `${item.id}:${item.count}:${item.pending}`), ['p1:0:true', 'p2:2:false'])
    assert.deepEqual(rail.custom.map(item => `${item.id}:${item.count}:${item.pending}`), ['custom-1:1:false', 'custom-2:0:true'])
  })

  await t.test('filterModelsByProviderKeyword 提供商 + 关键词筛选', () => {
    const models = [
      { id: 'gpt-4o', provider: 'p1', providerLabel: 'One', aliases: ['chat'] },
      { id: 'claude', provider: 'custom-1', providerLabel: 'Mine', aliases: [] },
    ]
    const nameOf = (provider, fallback) => fallback || provider || ''
    assert.deepEqual(logic.filterModelsByProviderKeyword(models, 'all', 'chat', nameOf).map(m => m.id), ['gpt-4o'])
    assert.deepEqual(logic.filterModelsByProviderKeyword(models, 'custom-1', '', nameOf).map(m => m.id), ['claude'])
    assert.deepEqual(logic.filterModelsByProviderKeyword(models, 'p1', 'mine', nameOf), [])
  })

  await t.test('selectSourceAccountId 优先落盘→后端回读→队首，过滤不可用账号', () => {
    const accounts = [
      { id: 'a1', provider: 'p1', enabled: false },
      { id: 'a2', provider: 'p1', enabled: true },
      { id: 'a3', provider: 'p1', enabled: true, available: false },
      { id: 'a4', provider: 'p1', enabled: true, hasCredentials: true },
      { id: 'b1', provider: 'p2' },
    ]
    assert.deepEqual(logic.providerSourceAccounts(accounts, 'p1').map(a => a.id), ['a2', 'a4'])
    assert.equal(logic.selectSourceAccountId(accounts, 'p1', 'a4', 'a2').selected, 'a4')
    assert.equal(logic.selectSourceAccountId(accounts, 'p1', 'stale', 'a4').selected, 'a4')
    assert.equal(logic.selectSourceAccountId(accounts, 'p1', '', '').selected, 'a2')
    assert.equal(logic.selectSourceAccountId(accounts, 'p9', '', '').selected, '')
  })

  await t.test('能力位草稿与补丁校验（token 1..1e8，布尔三态）', () => {
    const draft = logic.buildCapabilityDraft({ maxInputTokens: 128000, supportsToolCall: true }, ['supportsToolCall'])
    assert.equal(draft.maxInputTokens, '128000')
    assert.equal(draft.supportsToolCall, 'on')
    assert.equal(draft.supportsImages, 'inherit')
    draft.supportsImages = 'off'
    draft.maxOutputTokens = '4096'
    const { patch, errorKey } = logic.buildCapabilityPatch(draft)
    assert.equal(errorKey, null)
    assert.equal(patch.maxInputTokens, 128000)
    assert.equal(patch.supportsToolCall, true)
    assert.equal(patch.supportsImages, false)
    assert.equal(patch.supportsVideo, null)
    draft.maxInputTokens = '0'
    assert.equal(logic.buildCapabilityPatch(draft).errorKey, 'maxInputTokens')
    assert.equal(logic.capabilitySourceHint({ capSources: { supportsImages: 'modelsdev' } }, 'supportsImages'), 'modelsdev')
    assert.equal(logic.capabilitySourceHint(null, 'supportsImages'), '')
  })

  await t.test('reasoningOptions / modelAliasMappings / modelDefaultReasoning', () => {
    assert.deepEqual(logic.reasoningOptions({ reasoningLevels: ['low', 'high'] }, ['a', 'b']), ['low', 'high'])
    assert.deepEqual(logic.reasoningOptions({ reasoningLevels: null }, ['a', 'b']), ['a', 'b'])
    assert.deepEqual(logic.reasoningOptions({ reasoningLevels: null }, null), [...logic.STANDARD_REASONING_OPTIONS])
    const model = { id: 'm1', provider: 'p1' }
    const mappings = [
      { alias: 'm1', target: 'm1', provider: 'p1', enabled: true, reasoning: 'high', isDefault: true },
      { alias: 'fast', target: 'm1', provider: 'p1', enabled: true, reasoning: '', isDefault: false },
      { alias: 'other', target: 'm2', provider: 'p1' },
    ]
    assert.equal(logic.modelDefaultReasoning(model, mappings), 'high')
    assert.deepEqual(logic.modelAliasMappings(model, mappings).map(item => `${item.alias}:${item.isDefault}`), ['m1:true', 'fast:false'])
    assert.equal(logic.modelDefaultReasoning({ id: 'm1', provider: 'custom-1', reasoning: 'medium' }, []), 'medium')
  })
})
