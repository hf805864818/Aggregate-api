// 对话模型选择器（ChatView 的「选择对话模型」抽屉）候选清单纯逻辑单测。
// 跑法：node --test desktop-tauri/mobile/test/chat-model-picker.test.mjs

import test from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'

register('./ts-resolve-hook.mjs', import.meta.url)
const logic = await import('../src/core/chat-model-picker.ts')

const manageRow = (provider, id, extra = {}) => ({
  id,
  name: id,
  provider,
  providerLabel: '',
  enabled: true,
  ...extra,
})

const customRecord = (id, name, models) => ({
  id,
  name,
  protocol: 'chat_completions',
  models: models.map(item => ({ id: item.id, enabled: item.enabled !== false, ...(item.protocol ? { protocol: item.protocol } : {}) })),
})

test('chat_model_picker', async t => {
  await t.test('合并全部提供商：内置在前的顺序保留，自定义提供商追加在后', () => {
    const rows = logic.buildChatModelChoices(
      [
        manageRow('workbuddy', 'wb-1'),
        manageRow('bohrium', 'coze-2.2-turbo@messages'),
        manageRow('bohrium', 'deepseek-v4.1-flash-1214'),
        manageRow('codex-subscription', 'gpt-5-codex'),
      ],
      [customRecord('custom-1', '我的中转', [{ id: 'claude-sonnet-4.5' }, { id: 'gpt-4o-mini' }])],
    )
    assert.deepEqual(rows.map(row => `${row.provider}/${row.id}`), [
      'workbuddy/wb-1',
      'bohrium/coze-2.2-turbo@messages',
      'bohrium/deepseek-v4.1-flash-1214',
      'codex-subscription/gpt-5-codex',
      'custom-1/claude-sonnet-4.5',
      'custom-1/gpt-4o-mini',
    ])
    assert.equal(rows[1].providerLabel, '')
    assert.equal(rows[4].providerLabel, '我的中转')
  })

  await t.test('禁用的模型与禁用的自定义模型不出现', () => {
    const rows = logic.buildChatModelChoices(
      [
        manageRow('bohrium', 'on'),
        manageRow('bohrium', 'off', { enabled: false }),
      ],
      [customRecord('custom-1', '中转', [{ id: 'a' }, { id: 'b', enabled: false }])],
    )
    assert.deepEqual(rows.map(row => row.id), ['on', 'a'])
  })

  await t.test('非对话模型（生图/编辑/向量/重排/决策）不出现', () => {
    const rows = logic.buildChatModelChoices(
      [
        manageRow('bohrium', 'chat-model'),
        manageRow('bohrium', 'img', { kind: 'image' }),
        manageRow('bohrium', 'img-gen', { supports_image_generation: true }),
        manageRow('bohrium', 'img-edit', { supports_image_editing: true }),
        manageRow('bohrium', 'emb', { kind: 'embedding' }),
        manageRow('bohrium', 'emb2', { supports_embeddings: true }),
        manageRow('bohrium', 'rerank', { supports_rerank: true }),
        manageRow('bohrium', 'dec', { kind: 'decision' }),
      ],
      [{
        id: 'custom-1',
        name: '中转',
        protocol: 'chat_completions',
        models: [
          { id: 'custom-chat', enabled: true },
          { id: 'custom-img', enabled: true, protocol: 'images' },
          { id: 'custom-emb', enabled: true, protocol: 'embeddings' },
          { id: 'text-embedding-3-small', enabled: true },
        ],
      }],
    )
    assert.deepEqual(rows.map(row => row.id), ['chat-model', 'custom-chat'])
  })

  await t.test('同名同 id 跨提供商都保留（路由按主备），同家重复只留第一条', () => {
    const rows = logic.buildChatModelChoices(
      [
        manageRow('workbuddy', 'shared-model'),
        manageRow('bohrium', 'shared-model'),
        manageRow('bohrium', 'SHARED-MODEL'),
        manageRow('bohrium', '  '),
      ],
      [customRecord('custom-1', '中转', [{ id: 'shared-model' }])],
    )
    assert.deepEqual(rows.map(row => `${row.provider}/${row.id}`), [
      'workbuddy/shared-model',
      'bohrium/shared-model',
      'custom-1/shared-model',
    ])
  })

  await t.test('空输入与缺字段不炸；无 provider 的行不展示', () => {
    assert.deepEqual(logic.buildChatModelChoices(undefined, undefined), [])
    assert.deepEqual(logic.buildChatModelChoices([{ id: 'x' }, null, { provider: 'bohrium' }], null), [])
  })

  await t.test('自定义提供商：非对话协议与按模型名推导的向量/重排模型不出现，别名映射保留', () => {
    const rows = logic.buildChatModelChoices([], [{
      id: 'custom-2',
      name: '中转',
      protocol: 'chat_completions',
      models: [
        { id: 'deepseek-chat', enabled: true },
        { id: 'text-embedding-3-small', enabled: true },
        { id: 'bge-m3', enabled: true },
        { id: 'gte-rerank-v2', enabled: true },
        { id: 'dall-e-3', enabled: true, protocol: 'images' },
        { id: 'disabled-chat', enabled: false },
      ],
      mappings: [
        { alias: 'deepseek-chat', target: 'deepseek-chat', enabled: true },
        { alias: 'fast', target: 'deepseek-chat', enabled: true },
        { alias: 'off-alias', target: 'deepseek-chat', enabled: false },
        { alias: 'ghost', target: 'missing', enabled: true },
      ],
    }])
    assert.deepEqual(rows.map(row => row.id), ['deepseek-chat', 'fast'])
    assert.equal(rows[0].providerLabel, '中转')
  })

  await t.test('搜索按模型 ID 或提供商展示名过滤，不区分大小写', () => {
    const rows = logic.buildChatModelChoices(
      [manageRow('bohrium', 'coze-2.2-turbo@messages'), manageRow('workbuddy', 'claude-sonnet-4.5')],
      [customRecord('custom-1', '我的中转', [{ id: 'gpt-4o-mini' }])],
    )
    const labelOf = (provider, fallback) => (provider === 'custom-1' ? '我的中转' : provider === 'bohrium' ? '玻尔·科学空间' : 'WorkBuddy')
    assert.deepEqual(logic.filterChatModelChoices(rows, 'COZE', labelOf).map(row => row.id), ['coze-2.2-turbo@messages'])
    assert.deepEqual(logic.filterChatModelChoices(rows, ' 玻尔 ', labelOf).map(row => row.id), ['coze-2.2-turbo@messages'])
    assert.deepEqual(logic.filterChatModelChoices(rows, '中转', labelOf).map(row => row.id), ['gpt-4o-mini'])
    assert.deepEqual(logic.filterChatModelChoices(rows, 'workbuddy', labelOf).map(row => row.id), ['claude-sonnet-4.5'])
    assert.equal(logic.filterChatModelChoices(rows, '', labelOf).length, 3)
  })

  await t.test('默认选中模型按 id 大小写不敏感匹配当前行', () => {
    const rows = logic.buildChatModelChoices(
      [manageRow('bohrium', 'coze-2.2-turbo@messages')],
      [customRecord('custom-1', '中转', [{ id: 'GPT-4o-mini' }])],
    )
    assert.equal(logic.isChatModelSelected(rows[0], 'COZE-2.2-TURBO@MESSAGES'), true)
    assert.equal(logic.isChatModelSelected(rows[1], 'gpt-4o-mini'), true)
    assert.equal(logic.isChatModelSelected(rows[1], 'other'), false)
    assert.equal(logic.isChatModelSelected(rows[1], ''), false)
  })

  /* ── 首选数据源：/api/session 的 models（catalog::session_models），与桌面 modelOptionsFrom 同口径 ── */

  const sessionRow = (provider, id, extra = {}) => ({
    id,
    name: id,
    object: 'model',
    owned_by: 'workbuddy',
    kind: 'chat',
    supports_image_generation: false,
    supports_image_editing: false,
    supports_embeddings: false,
    supports_rerank: false,
    supports_decisions: false,
    provider,
    providerLabel: '',
    ...extra,
  })

  await t.test('session models 优先：按对外目录顺序输出，带 provider，别名的 name 与 id 不同时保留展示名', () => {
    const rows = logic.buildChatModelChoices(
      [manageRow('workbuddy', 'stale-manage-row')],
      [customRecord('custom-1', '中转', [{ id: 'should-not-appear-because-session-wins' }])],
      [
        sessionRow('workbuddy', 'Kimi-K3', { name: 'Kimi-K3' }),
        sessionRow('workbuddy', 'Phanthy-fast', { name: 'Phanthy Fast' }),
        sessionRow('bohrium', 'deepseek-v4.1-flash-1214'),
        sessionRow('custom-1', 'claude-sonnet-4.5', { providerLabel: '我的中转' }),
        sessionRow('routing-group', 'my-group', { name: '我的分组', routing_group: true }),
      ],
    )
    assert.deepEqual(rows.map(row => `${row.provider}/${row.id}`), [
      'workbuddy/Kimi-K3',
      'workbuddy/Phanthy-fast',
      'bohrium/deepseek-v4.1-flash-1214',
      'custom-1/claude-sonnet-4.5',
      'routing-group/my-group',
    ])
    assert.equal(rows[0].name, undefined) // name === id 不重复带
    assert.equal(rows[1].name, 'Phanthy Fast')
    assert.equal(rows[3].providerLabel, '我的中转')
    assert.equal(rows[4].routingGroup, true)
  })

  await t.test('session models：桌面口径排除非对话模型（kind / supports_*），生图编辑位不误杀对话模型', () => {
    const rows = logic.buildChatModelChoicesFromSession([
      sessionRow('workbuddy', 'chat-1'),
      sessionRow('workbuddy', 'img-kind', { kind: 'image' }),
      sessionRow('workbuddy', 'img-gen', { supports_image_generation: true }),
      sessionRow('workbuddy', 'emb-kind', { kind: 'embedding' }),
      sessionRow('workbuddy', 'emb-flag', { supports_embeddings: true }),
      sessionRow('workbuddy', 'rr-kind', { kind: 'rerank' }),
      sessionRow('workbuddy', 'rr-flag', { supports_rerank: true }),
      sessionRow('workbuddy', 'dec-kind', { kind: 'decision' }),
      sessionRow('workbuddy', 'dec-flag', { supports_decisions: true }),
      // 编辑位单独的对话模型：桌面 modelOptionsFrom 不排除、`/v1/models` 里它恒 false 但旧 manage 口径会误杀
      sessionRow('workbuddy', 'chat-with-image-input', { supports_images: true }),
    ])
    assert.deepEqual(rows.map(row => row.id), ['chat-1', 'chat-with-image-input'])
  })

  await t.test('session models：同 id 跨提供商只保留第一条（与 modelOptionsFrom 的 seen 同义），大小写不敏感', () => {
    const rows = logic.buildChatModelChoicesFromSession([
      sessionRow('workbuddy', 'Shared-Model'),
      sessionRow('bohrium', 'shared-model'),
      sessionRow('bohrium', 'shared-model'),
      sessionRow('bohrium', '  '),
      sessionRow('workbuddy', 'next'),
    ])
    assert.deepEqual(rows.map(row => `${row.provider}/${row.id}`), [
      'workbuddy/Shared-Model',
      'workbuddy/next',
    ])
  })

  await t.test('session models：缺 provider 时 owned_by 兜底；两者都无的行不展示；空输入不炸', () => {
    const rows = logic.buildChatModelChoicesFromSession([
      { id: 'only-owned', kind: 'chat', owned_by: 'bohrium' },
      { id: 'no-provider', kind: 'chat' },
      null,
      undefined,
      { provider: 'workbuddy', kind: 'chat' },
    ])
    assert.deepEqual(rows.map(row => `${row.provider}/${row.id}`), ['bohrium/only-owned'])
    assert.deepEqual(logic.buildChatModelChoicesFromSession(undefined), [])
    assert.deepEqual(logic.buildChatModelChoicesFromSession([]), [])
  })

  await t.test('session models 为空数组 → 空清单（与桌面同口径，不回退 manage）', () => {
    assert.deepEqual(logic.buildChatModelChoices([manageRow('bohrium', 'db-only')], [], []), [])
  })

  await t.test('session models 缺失（旧后端）→ 回退 manage 两路；manage 行上的 aliases 也进清单', () => {
    const rows = logic.buildChatModelChoices(
      [
        manageRow('workbuddy', 'Kimi-K3', { aliases: ['kimi-k3', 'Kimi-K3-proxy'] }),
        manageRow('workbuddy', 'off-model', { enabled: false, aliases: ['off-alias'] }),
        manageRow('workbuddy', 'img', { kind: 'image', aliases: ['img-alias'] }),
        manageRow('bohrium', 'img-edit-only', { supports_image_editing: true }),
        manageRow('bohrium', 'coze-2.2-turbo@messages'),
      ],
      [customRecord('custom-1', '我的中转', [{ id: 'gpt-4o-mini' }])],
      undefined,
    )
    assert.deepEqual(rows.map(row => `${row.provider}/${row.id}`), [
      'workbuddy/Kimi-K3',
      'bohrium/coze-2.2-turbo@messages',
      'custom-1/gpt-4o-mini',
      'workbuddy/Kimi-K3-proxy',
    ])
  })

  await t.test('自定义提供商别名：目标被禁用时别名也不可用（与服务端 resolve 同口径）', () => {
    const rows = logic.buildChatModelChoices([], [{
      id: 'custom-3',
      name: '中转',
      protocol: 'chat_completions',
      models: [
        { id: 'disabled-target', enabled: false },
        { id: 'live-target', enabled: true },
      ],
      mappings: [
        { alias: 'alias-to-disabled', target: 'disabled-target', enabled: true },
        { alias: 'alias-to-live', target: 'live-target', enabled: true },
      ],
    }])
    assert.deepEqual(rows.map(row => row.id), ['live-target', 'alias-to-live'])
  })

  await t.test('分组：按 provider 首次出现顺序分组、组内保持原序，第一组同样有标题，空输入无组', () => {
    const rows = logic.buildChatModelChoicesFromSession([
      sessionRow('workbuddy', 'kimi-k2.7-code'),
      sessionRow('workbuddy', 'Phanthy-fast', { name: 'Phanthy Fast' }),
      sessionRow('workbuddy', 'Phanthy-pro'),
      sessionRow('raccoon', 'raccoon-1'),
      sessionRow('magpie', 'magpie-1'),
      sessionRow('workbuddy', 'kimi-k3'),
    ])
    const labelOf = (provider) => ({ workbuddy: 'WorkBuddy 国内版', raccoon: '小浣熊', magpie: '商汤小浣熊 · Magpie' }[provider] || provider)
    const groups = logic.groupChatModelChoices(rows, labelOf)
    assert.deepEqual(groups.map(g => `${g.label} · ${g.items.length}`), [
      'WorkBuddy 国内版 · 4',
      '小浣熊 · 1',
      '商汤小浣熊 · Magpie · 1',
    ])
    assert.deepEqual(groups[0].items.map(row => row.id), ['kimi-k2.7-code', 'Phanthy-fast', 'Phanthy-pro', 'kimi-k3'])
    assert.equal(groups[0].key, 'workbuddy')
    // 每个组（包括第 1 组）都自带 label，渲染端逐组打 SectionHeader
    assert.deepEqual(groups[0].key, 'workbuddy')
    assert.equal(groups[0].label, 'WorkBuddy 国内版')
    assert.deepEqual(logic.groupChatModelChoices([], labelOf), [])
    // provider 大小写不同也归到同一组（组的 key 统一小写）
    const mixed = logic.groupChatModelChoices([
      { id: 'a', provider: 'WorkBuddy', providerLabel: '' },
      { id: 'b', provider: 'workbuddy', providerLabel: '' },
    ], labelOf)
    assert.equal(mixed.length, 1)
    assert.equal(mixed[0].items.length, 2)
  })

  await t.test('组标题文本：{label} · {n} 个模型（与 ChatView SectionHeader 拼接一致）', () => {
    const rows = logic.buildChatModelChoicesFromSession([
      sessionRow('magpie', 'magpie-1'),
    ])
    const group = logic.groupChatModelChoices(rows, () => '商汤小浣熊 · Magpie')[0]
    const heading = `${group.label} · ${'{n} 个模型'.replace('{n}', String(group.items.length))}`
    assert.equal(heading, '商汤小浣熊 · Magpie · 1 个模型')
  })

  await t.test('搜索：按 id、展示名 name、提供商展示名过滤；空搜索保留原序', () => {
    const rows = logic.buildChatModelChoicesFromSession([
      sessionRow('workbuddy', 'Phanthy-fast', { name: 'Phanthy Fast', providerLabel: 'WorkBuddy 国内版' }),
      sessionRow('custom-phanthy001', 'claude-sonnet-4.6', { providerLabel: 'PhanthyCode 云端' }),
    ])
    const labelOf = (provider, fallback) => fallback || provider
    assert.deepEqual(logic.filterChatModelChoices(rows, 'fast', labelOf).map(r => r.id), ['Phanthy-fast'])
    assert.deepEqual(logic.filterChatModelChoices(rows, '云端', labelOf).map(r => r.id), ['claude-sonnet-4.6'])
    assert.deepEqual(logic.filterChatModelChoices(rows, 'workbuddy', labelOf).map(r => r.id), ['Phanthy-fast'])
    assert.deepEqual(logic.filterChatModelChoices(rows, '  PHANTHY ', labelOf).map(r => r.id), ['Phanthy-fast', 'claude-sonnet-4.6'])
    assert.equal(logic.filterChatModelChoices(rows, '', labelOf).length, 2)
    assert.equal(logic.filterChatModelChoices(rows, 'nothing-matches', labelOf).length, 0)
  })

  await t.test('sessionModelsOf：只认数组，缺失/非数组返回 null（调用方回退 manage）', () => {
    assert.deepEqual(logic.sessionModelsOf({ models: [{ id: 'a', provider: 'p' }] }), [{ id: 'a', provider: 'p' }])
    assert.deepEqual(logic.sessionModelsOf({ models: [] }), [])
    assert.equal(logic.sessionModelsOf({}), null)
    assert.equal(logic.sessionModelsOf(null), null)
    assert.equal(logic.sessionModelsOf(undefined), null)
    assert.equal(logic.sessionModelsOf({ models: { bad: true } }), null)
  })

  await t.test('isDesktopChatModel 与桌面 modelOptionsFrom 排除表逐条对齐', () => {
    // 桌面：kind=image / kinds+flag / embedding / rerank / decision；且不含 protocol / image_editing
    assert.equal(logic.isDesktopChatModel({ kind: 'chat', protocol: 'responses' }), true)
    assert.equal(logic.isDesktopChatModel({ kind: 'chat', supports_image_editing: true }), true)
    for (const kind of ['image', 'embedding', 'rerank', 'decision']) {
      assert.equal(logic.isDesktopChatModel({ kind }), false, kind)
    }
    assert.equal(logic.isDesktopChatModel({ kind: 'IMAGE' }), false)
    for (const flag of ['supports_image_generation', 'supports_embeddings', 'supports_rerank', 'supports_decisions']) {
      assert.equal(logic.isDesktopChatModel({ kind: 'chat', [flag]: true }), false, flag)
      assert.equal(logic.isDesktopChatModel({ kind: 'chat', [flag]: false }), true, flag)
    }
    assert.equal(logic.isDesktopChatModel(null), false)
    assert.equal(logic.isDesktopChatModel(undefined), false)
  })
})
