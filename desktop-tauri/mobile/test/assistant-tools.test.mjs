// 手机端助手工具调用链纯逻辑单测（G-19）：definitions 组装 / tool_calls 解析 / 权限判定。
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  AssistantStreamAccumulator,
  MOBILE_ASSISTANT_TOOLS,
  assistantFileContext,
  assistantImageContext,
  replayMessages,
  toWireMessages,
} from '../src/core/assistant-chat.ts'
import {
  buildToolDefinitions,
  classifyToolCall,
  isToolEnabled,
  normalizePermissionMode,
  parseToolArguments,
} from '../src/core/assistant-tool-policy.ts'

const HASH_ID = 'b'.repeat(64)

function sampleTools() {
  return [
    { id: 'first', desc: 'first desc', params: { type: 'object', properties: { a: { type: 'string' } } } },
    { id: 'second', desc: 'second desc', params: { type: 'object' } },
    { id: 'third', desc: 'third desc', params: { type: 'object' } },
  ]
}

test('buildToolDefinitions_filters_and_preserves_order', async t => {
  await t.test('只保留已勾选且在可执行清单里的工具，顺序与传入一致', () => {
    const defs = buildToolDefinitions(sampleTools(), { first: true, second: false, third: true }, ['third', 'first'])
    assert.deepEqual(defs.map(item => item.function.name), ['first', 'third'])
    assert.equal(defs[0].type, 'function')
    assert.equal(defs[0].function.description, 'first desc')
    assert.deepEqual(defs[0].function.parameters, sampleTools()[0].params)
  })

  await t.test('勾选表缺失 / 未加载 / 非 true 一律不发', () => {
    assert.deepEqual(buildToolDefinitions(sampleTools(), null), [])
    assert.deepEqual(buildToolDefinitions(sampleTools(), undefined), [])
    assert.deepEqual(buildToolDefinitions(sampleTools(), {}), [])
    assert.deepEqual(buildToolDefinitions(sampleTools(), { first: 'yes' }), [])
    assert.equal(isToolEnabled({ first: true, second: false }, 'first'), true)
    assert.equal(isToolEnabled({ first: false }, 'first'), false)
  })

  await t.test('19 个手机工具全勾选时全部下发且顺序与设置页一致', () => {
    const enabled = Object.fromEntries(MOBILE_ASSISTANT_TOOLS.map(tool => [tool.id, true]))
    const sources = MOBILE_ASSISTANT_TOOLS.map(tool => ({
      id: tool.id,
      desc: tool.desc,
      params: { type: 'object' },
    }))
    const defs = buildToolDefinitions(sources, enabled)
    assert.equal(defs.length, 19)
    assert.deepEqual(
      defs.map(item => item.function.name),
      MOBILE_ASSISTANT_TOOLS.map(tool => tool.id),
    )
    const oneOff = buildToolDefinitions(sources, { ...enabled, list_models: false })
    assert.equal(oneOff.length, 18)
    assert.equal(oneOff.some(item => item.function.name === 'list_models'), false)
    const filtered = buildToolDefinitions(
      sources,
      enabled,
      MOBILE_ASSISTANT_TOOLS.map(tool => tool.id).filter(id => id !== 'test_model'),
    )
    assert.equal(filtered.some(item => item.function.name === 'test_model'), false)
  })
})

test('parseToolArguments_is_lenient', () => {
  assert.deepEqual(parseToolArguments('{"provider":"workbuddy","position":2}'), { provider: 'workbuddy', position: 2 })
  assert.deepEqual(parseToolArguments(''), {})
  assert.deepEqual(parseToolArguments('   '), {})
  assert.deepEqual(parseToolArguments('not json'), {})
  assert.deepEqual(parseToolArguments('[1,2,3]'), {})
  assert.deepEqual(parseToolArguments('"text"'), {})
})

test('classifyToolCall_permission_modes', async t => {
  const read = { id: 'list_accounts', kind: 'read' }
  const write = { id: 'set_model_enabled', kind: 'write' }
  const run = { id: 'test_model', kind: 'run' }
  const balance = { id: 'list_account_balance', kind: 'read' }
  const enabled = { list_accounts: true, set_model_enabled: true, test_model: true, list_account_balance: true }

  await t.test('只读自动执行，写入 / 消耗按模式判定', () => {
    assert.deepEqual(classifyToolCall({ tool: read, enabled, mode: 'confirm' }), { action: 'run', auto: false })
    assert.deepEqual(classifyToolCall({ tool: read, enabled, mode: 'full' }), { action: 'run', auto: false })
    assert.deepEqual(classifyToolCall({ tool: write, enabled, mode: 'confirm' }), { action: 'confirm' })
    assert.deepEqual(classifyToolCall({ tool: write, enabled, mode: undefined }), { action: 'confirm' })
    assert.deepEqual(classifyToolCall({ tool: write, enabled, mode: 'full' }), { action: 'run', auto: true })
    assert.deepEqual(classifyToolCall({ tool: run, enabled, mode: 'confirm' }), { action: 'confirm' })
    assert.deepEqual(classifyToolCall({ tool: run, enabled, mode: 'full' }), { action: 'run', auto: true })
    assert.equal(normalizePermissionMode('full'), 'full')
    assert.equal(normalizePermissionMode('confirm'), 'confirm')
    assert.equal(normalizePermissionMode('weird'), 'confirm')
    assert.equal(normalizePermissionMode(null), 'confirm')
  })

  await t.test('实时余额刷新按改动类处理；读缓存仍自动', () => {
    assert.deepEqual(classifyToolCall({ tool: balance, enabled, mode: 'confirm', args: {} }), { action: 'run', auto: false })
    assert.deepEqual(classifyToolCall({ tool: balance, enabled, mode: 'confirm', args: { refresh: false } }), { action: 'run', auto: false })
    assert.deepEqual(classifyToolCall({ tool: balance, enabled, mode: 'confirm', args: { refresh: true } }), { action: 'confirm' })
    assert.deepEqual(classifyToolCall({ tool: balance, enabled, mode: 'full', args: { refresh: true } }), { action: 'run', auto: true })
  })

  await t.test('未知 / 未授权 / 不可执行一律拒绝', () => {
    assert.deepEqual(classifyToolCall({ tool: null, enabled, mode: 'full' }), { action: 'fail', code: 'unknown' })
    assert.deepEqual(classifyToolCall({ tool: read, enabled: { ...enabled, list_accounts: false }, mode: 'full' }), { action: 'fail', code: 'denied' })
    assert.deepEqual(classifyToolCall({ tool: write, enabled: undefined, mode: 'confirm' }), { action: 'fail', code: 'denied' })
    assert.deepEqual(
      classifyToolCall({ tool: run, enabled, executable: ['list_accounts'], mode: 'full' }),
      { action: 'fail', code: 'not_executable' },
    )
  })
})

test('tool_calls_stream_events_flow_into_wire_and_replay', async t => {
  await t.test('流式分片累积为 toolCalls，参数解析与 wire 转换保持原样', () => {
    const acc = new AssistantStreamAccumulator()
    const events = []
    events.push(...acc.ingestChunk({
      choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'list_accounts', arguments: '{"en' } }] } }],
    }, 'incomplete'))
    events.push(...acc.ingestChunk({
      choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'abled":true}' } }] }, finish_reason: 'tool_calls' }],
    }, 'incomplete'))
    events.push(...acc.complete('incomplete'))
    const toolEvent = events.find(event => event.type === 'toolCalls')
    assert.ok(toolEvent)
    assert.deepEqual(toolEvent.calls, [{ id: 'call_1', name: 'list_accounts', arguments: '{"enabled":true}' }])
    assert.deepEqual(parseToolArguments(toolEvent.calls[0].arguments), { enabled: true })
    const decision = classifyToolCall({
      tool: { id: 'list_accounts', kind: 'read' },
      enabled: { list_accounts: true },
      mode: 'confirm',
      args: parseToolArguments(toolEvent.calls[0].arguments),
    })
    assert.deepEqual(decision, { action: 'run', auto: false })
    const wire = toWireMessages([
      { id: 'u1', role: 'user', content: '看看账号' },
      { id: 'a1', role: 'assistant', content: '', toolCalls: toolEvent.calls },
      { id: 't1', role: 'tool', toolCallId: 'call_1', content: '{"ok":true}' },
    ])
    assert.equal(wire[1].tool_calls[0].function.name, 'list_accounts')
    assert.equal(wire[2].tool_call_id, 'call_1')
  })

  await t.test('live 工具卡覆盖待确认 / 执行中状态，带确认计划', () => {
    const messages = [
      { id: 'u1', role: 'user', content: '禁用模型' },
      {
        id: 'a1',
        role: 'assistant',
        content: '',
        toolCalls: [{ id: 'c1', name: 'set_model_enabled', arguments: '{"items":[]}' }],
      },
    ]
    const plan = {
      lead: '将修改 1 个模型的启停状态：',
      table: { head: ['提供商', '模型', '改成'], rows: [['workbuddy', 'm1', '禁用']] },
      note: '改动立即生效',
    }
    const items = replayMessages(messages, null, undefined, {
      c1: { state: 'confirm', plan },
    })
    const tool = items.find(item => item.kind === 'tool')
    assert.equal(tool.state, 'confirm')
    assert.deepEqual(tool.plan, plan)

    const running = replayMessages(messages, null, undefined, {
      c1: { state: 'running' },
    }).find(item => item.kind === 'tool')
    assert.equal(running.state, 'running')
    assert.equal(running.plan, undefined)

    // 没有 live 覆盖且没有结果消息时仍按历史回放标为已取消
    const cancelled = replayMessages(messages, null).find(item => item.kind === 'tool')
    assert.equal(cancelled.state, 'cancelled')
  })
})

test('attachment_and_image_context_follow_latest_message', () => {
  const files = [{ name: 'a.json', size: 10, text: '{"provider":"workbuddy"}' }]
  const messages = [
    { id: 'u1', role: 'user', content: 'first', files: [{ name: 'old.json', size: 2, text: '{}' }] },
    { id: 'u2', role: 'user', content: 'second' },
    { id: 'u3', role: 'user', content: 'third', files },
  ]
  assert.deepEqual(assistantFileContext(messages), files)
  assert.deepEqual(assistantFileContext([{ role: 'assistant', files }]), [])

  const imageMessages = [
    { id: 'u1', role: 'user', content: 'img', images: ['data:image/png;base64,AAA'] },
    { id: 't1', role: 'tool', toolCallId: 'c1', content: '', images: [{ id: HASH_ID, mime: 'image/png', width: 4, height: 4 }] },
  ]
  assert.deepEqual(assistantImageContext(imageMessages), [`assistant-image:${HASH_ID}`])
  assert.deepEqual(
    assistantImageContext([{ role: 'user', content: 'img', images: ['data:image/png;base64,AAA'] }]),
    ['data:image/png;base64,AAA'],
  )
  assert.deepEqual(assistantImageContext([]), [])
})
