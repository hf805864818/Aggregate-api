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
})
