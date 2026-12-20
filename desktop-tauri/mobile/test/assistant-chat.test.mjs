// 手机端「对话」增强纯逻辑单测（G-19 / S-133..S-142 可落地逻辑）。
// 跑法：node --test test/assistant-chat.test.mjs（或 npm --prefix desktop-tauri/mobile run test:unit）
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  AssistantStreamAccumulator,
  MAX_FILE_PREVIEW_CHARS,
  MOBILE_ASSISTANT_TOOLS,
  REASONING_LEVELS,
  SseFrameBuffer,
  assistantTitle,
  classifyIncomingFile,
  filterSessions,
  formatFileSize,
  imageScaleDimensions,
  mobileToolById,
  normalizeTextFileContent,
  parseAssistantMessages,
  planAttachmentBatch,
  reasoningLevelLabel,
  replayMessages,
  shouldReencodeImage,
  toWireMessages,
  userContentWithFiles,
} from '../src/core/assistant-chat.ts'

const HASH_ID = 'a'.repeat(64)
const INCOMPLETE = '模型响应未完整结束'

test('parseAssistantMessages_normalizes_wire_history', async t => {
  await t.test('用户多模态数组 / 文件 / 助手 tool_calls / 工具结果与图片', () => {
    const parsed = parseAssistantMessages([
      {
        id: 'u1',
        role: 'user',
        createdAt: 100,
        content: [
          { type: 'text', text: '看看这张图' },
          { type: 'image_url', image_url: { url: 'data:image/png;base64,AAA' } },
        ],
        files: [{ name: 'a.json', size: 12, text: '{"x":1}' }],
      },
      {
        id: 'a1',
        role: 'assistant',
        reasoning: '先查一下',
        model: 'm-1',
        content: '要调工具',
        toolCalls: [
          { id: 'c1', type: 'function', function: { name: 'generate_images', arguments: '{"prompt":"cat"}' } },
          { id: 'c2', name: 'edit_images', arguments: { prompt: 'dog' } },
        ],
      },
      {
        id: 't1',
        role: 'tool',
        toolCallId: 'c1',
        content: '{"ok":true}',
        outcome: { state: 'done', summary: '已生成 1 张图片', auto: true },
        images: [{ id: HASH_ID, mime: 'image/png', width: 10, height: 20 }],
      },
      { id: 'bad', role: 'system', content: 'skip' },
      null,
    ])

    assert.equal(parsed.length, 3)
    assert.equal(parsed[0].role, 'user')
    assert.equal(parsed[0].content, '看看这张图')
    assert.deepEqual(parsed[0].images, ['data:image/png;base64,AAA'])
    assert.deepEqual(parsed[0].files, [{ name: 'a.json', size: 12, text: '{"x":1}' }])
    assert.equal(parsed[0].createdAt, 100)

    assert.equal(parsed[1].role, 'assistant')
    assert.equal(parsed[1].reasoning, '先查一下')
    assert.equal(parsed[1].toolCalls.length, 2)
    assert.equal(parsed[1].toolCalls[0].name, 'generate_images')
    assert.equal(parsed[1].toolCalls[1].arguments, '{"prompt":"dog"}')

    assert.equal(parsed[2].role, 'tool')
    assert.equal(parsed[2].toolCallId, 'c1')
    assert.equal(parsed[2].outcome.state, 'done')
    assert.equal(parsed[2].outcome.summary, '已生成 1 张图片')
    assert.equal(parsed[2].outcome.auto, true)
    assert.equal(parsed[2].images[0].id, HASH_ID)
    assert.equal(parsed[2].images[0].url, `/api/assistant/images/files/${HASH_ID}`)
  })

  await t.test('非数组 / 垃圾输入返回空数组', () => {
    assert.deepEqual(parseAssistantMessages(null), [])
    assert.deepEqual(parseAssistantMessages('x'), [])
  })
})

test('toWireMessages_converts_mobile_messages', async t => {
  await t.test('用户带文件与图片时生成 block + 多模态 parts', () => {
    const big = JSON.stringify({ provider: 'p', token: 't'.repeat(MAX_FILE_PREVIEW_CHARS + 10) })
    const wire = toWireMessages([{
      id: 'u1',
      role: 'user',
      content: '帮我看看',
      files: [{ name: 'a.json', size: big.length, text: big }],
      images: ['data:image/png;base64,AAA'],
    }])
    assert.equal(wire.length, 1)
    assert.equal(wire[0].role, 'user')
    assert.ok(Array.isArray(wire[0].content))
    const parts = wire[0].content
    assert.equal(parts[0].type, 'text')
    assert.ok(parts[0].text.includes('【用户上传的文件】'))
    assert.ok(parts[0].text.includes('顶层字段：provider, token'))
    assert.ok(parts[0].text.includes('预览已截断'))
    assert.equal(parts[1].type, 'image_url')
  })

  await t.test('纯文本用户消息保持字符串；助手 tool_calls 与工具消息还原协议字段', () => {
    const wire = toWireMessages([
      { id: 'u1', role: 'user', content: 'hi' },
      {
        id: 'a1',
        role: 'assistant',
        content: '',
        toolCalls: [{ id: 'c1', name: 'generate_images', arguments: '{"prompt":"cat"}' }],
      },
      { id: 't1', role: 'tool', toolCallId: 'c1', content: 'ok', images: [{ id: HASH_ID, url: '', mime: 'image/png', width: 1, height: 1 }] },
    ])
    assert.deepEqual(wire[0], { role: 'user', content: 'hi' })
    assert.equal(wire[1].role, 'assistant')
    assert.deepEqual(wire[1].tool_calls, [{
      id: 'c1',
      type: 'function',
      function: { name: 'generate_images', arguments: '{"prompt":"cat"}' },
    }])
    assert.deepEqual(wire[2], { role: 'tool', tool_call_id: 'c1', content: 'ok' })
  })
})

test('file_helpers_keep_desktop_contract', async t => {
  await t.test('userContentWithFiles 编号、顶层字段与截断提示', () => {
    const text = userContentWithFiles('', [{ name: 'x.json', size: 10, text: '{"a":1}' }])
    assert.ok(text.includes('【附件 1：x.json'))
    assert.ok(text.includes('顶层字段：a'))
    assert.ok(text.includes('attachment:1'))
    const truncated = userContentWithFiles('', [{
      name: 'big.info',
      size: 5000,
      text: 'x'.repeat(MAX_FILE_PREVIEW_CHARS + 100),
    }])
    assert.ok(truncated.includes('预览已截断'))
    assert.ok(truncated.includes('剩余 100 字符'))
  })

  await t.test('formatFileSize 与 assistantTitle', () => {
    assert.equal(formatFileSize(512), '512 B')
    assert.equal(formatFileSize(1536), '1.5 KB')
    assert.equal(formatFileSize(2 * 1024 * 1024), '2 MB')
    assert.equal(assistantTitle([{ id: 'u', role: 'user', content: '  hello   world  ' }]), 'hello world')
    assert.equal(
      assistantTitle([{ id: 'u', role: 'user', content: '', files: [{ name: 'cred.json', size: 1, text: '{}' }] }]),
      'cred.json',
    )
    assert.equal(assistantTitle([{ id: 'u', role: 'user', content: 'x'.repeat(50) }]), `${'x'.repeat(40)}…`)
  })
})

test('attachment_planning_and_validation', async t => {
    await t.test('OEM 附件策略：任意文件接收，仅图片有体积/数量限制', () => {
    assert.equal(classifyIncomingFile({ name: 'a.png', size: 1, type: 'image/png' }), 'image')
    assert.equal(classifyIncomingFile({ name: 'a.png', size: 1, type: '' }), 'image')
    assert.equal(classifyIncomingFile({ name: 'cred.json', size: 1, type: '' }), 'text')
    assert.equal(classifyIncomingFile({ name: 'cred.info', size: 1, type: '' }), 'text')
    assert.equal(classifyIncomingFile({ name: 'cred.json', size: 1, type: 'application/json' }), 'text')
    assert.equal(classifyIncomingFile({ name: 'a.txt', size: 1, type: 'text/plain' }), 'text')
    assert.equal(classifyIncomingFile({ name: 'bundle.zip', size: 5 * 1024 * 1024, type: 'application/zip' }), 'text')
  })

  await t.test('planAttachmentBatch：文本附件取消 0.5MB 上限，仅保留数量上限', () => {
    const plan = planAttachmentBatch([
      { name: '1.png', size: 10, type: 'image/png' },
      { name: 'big.png', size: 11 * 1024 * 1024, type: 'image/png' },
      { name: '2.png', size: 10, type: 'image/png' },
      { name: '3.png', size: 10, type: 'image/png' },
      { name: 'a.json', size: 10, type: 'application/json' },
      { name: 'b.info', size: 10, type: '' },
      { name: 'c.json', size: 600 * 1024, type: 'application/json' },
      { name: 'd.json', size: 10, type: 'application/json' },
      { name: 'e.json', size: 10, type: 'application/json' },
      { name: 'x.txt', size: 10, type: 'text/plain' },
    ], 4, 0)
    assert.deepEqual(plan.images.map(item => item.name), ['1.png', '2.png'])
    assert.deepEqual(plan.textFiles.map(item => item.name), ['a.json', 'b.info', 'c.json'])
    assert.deepEqual(
      plan.skipped.map(item => `${item.name}:${item.reason}`),
      ['big.png:image_too_large', '3.png:image_limit', 'd.json:file_limit', 'e.json:file_limit', 'x.txt:file_limit'],
    )
  })

await t.test('normalizeTextFileContent 去 BOM / 空文件 / 二进制', () => {
    assert.deepEqual(normalizeTextFileContent('\uFEFF{"a":1}'), { ok: true, text: '{"a":1}' })
    assert.deepEqual(normalizeTextFileContent('   \n'), { ok: false, reason: 'empty' })
    assert.deepEqual(normalizeTextFileContent('a\u0000b'), { ok: false, reason: 'binary' })
  })

  await t.test('图片尺寸与重编码判定（GIF 不重编码）', () => {
    assert.deepEqual(imageScaleDimensions(3200, 1600), { width: 1600, height: 800, scale: 0.5 })
    assert.deepEqual(imageScaleDimensions(800, 600), { width: 800, height: 600, scale: 1 })
    assert.equal(shouldReencodeImage('image/png', 800, 600, 1000), false)
    assert.equal(shouldReencodeImage('image/png', 3200, 1600, 1000), true)
    assert.equal(shouldReencodeImage('image/png', 800, 600, 1_300_000), true)
    assert.equal(shouldReencodeImage('image/gif', 3200, 1600, 2_000_000), false)
  })
})

test('replayMessages_builds_ui_items_without_reexecuting_tools', async t => {
  const messages = [
    { id: 'u1', role: 'user', content: '生成图', images: ['data:image/png;base64,AAA'] },
    {
      id: 'a1',
      role: 'assistant',
      content: '好的',
      toolCalls: [
        { id: 'c1', name: 'generate_images', arguments: '{"prompt":"cat"}' },
        { id: 'c2', name: 'edit_images', arguments: '{}' },
        { id: 'c3', name: 'test_model', arguments: '{}' },
        { id: 'c4', name: 'list_models', arguments: '{}' },
      ],
    },
    {
      id: 't1',
      role: 'tool',
      toolCallId: 'c1',
      content: '{"data":[]}',
      images: [{ id: HASH_ID, url: `/api/assistant/images/files/${HASH_ID}`, mime: 'image/png', width: 1, height: 1 }],
      outcome: { state: 'done', summary: '已生成 1 张图片' },
    },
    { id: 't2', role: 'tool', toolCallId: 'c2', content: '工具执行失败：额度不足' },
    { id: 't3', role: 'tool', toolCallId: 'c3', content: '用户已停止，未执行这次操作。', outcome: { state: 'cancelled' } },
    { id: 'a2', role: 'assistant', content: '', reasoning: '思考中' },
    {
      id: 't4',
      role: 'tool',
      toolCallId: 'orphan',
      content: '',
      images: [{ id: 'b'.repeat(64), url: '', mime: 'image/webp', width: 2, height: 2 }],
    },
  ]
  const items = replayMessages(messages, 'fallback-model', 'a2')
  assert.deepEqual(items.map(item => item.kind), ['user', 'bot', 'tool', 'tool', 'tool', 'tool', 'bot', 'images'])

  const tools = items.filter(item => item.kind === 'tool')
  assert.deepEqual(tools.map(item => [item.call.id, item.state]), [
    ['c1', 'done'],
    ['c2', 'failed'],
    ['c3', 'cancelled'],
    ['c4', 'cancelled'],
  ])
  assert.equal(tools[0].summary, '已生成 1 张图片')
  assert.equal(tools[0].images.length, 1)
  assert.equal(tools[1].detail, '工具执行失败：额度不足')
  assert.match(tools[3].detail, /^$/)

  const streaming = items.find(item => item.kind === 'bot' && item.id === 'a2')
  assert.equal(streaming.streaming, true)
  assert.equal(streaming.reasoning, '思考中')
  assert.equal(streaming.model, 'fallback-model')

  const orphan = items.find(item => item.kind === 'images')
  assert.equal(orphan.images[0].id, 'b'.repeat(64))

  const toolOnly = replayMessages([{
    id: 'a3',
    role: 'assistant',
    content: '',
    toolCalls: [{ id: 'c9', name: 'generate_images', arguments: '{}' }],
  }], 'm')
  assert.deepEqual(toolOnly.map(item => item.kind), ['tool'])
})

test('sse_and_stream_accumulator', async t => {
  await t.test('SseFrameBuffer 处理跨分片、CRLF、多行 data 与尾帧', () => {
    const buffer = new SseFrameBuffer()
    assert.deepEqual(buffer.push('data: {"a"'), [])
    assert.deepEqual(buffer.push(':1}\r\n\r\ndata: [DONE]\n\n'), ['{"a":1}', '[DONE]'])
    assert.deepEqual(buffer.push('data: line1\ndata: line2\n\ndata: tail'), ['line1\nline2'])
    assert.deepEqual(buffer.flush(), ['tail'])
    assert.deepEqual(buffer.flush(), [])
  })

  await t.test('累积 content / reasoning 与 tool_calls 分片，结束时校验并产出事件', () => {
    const acc = new AssistantStreamAccumulator()
    const events = []
    events.push(...acc.ingestChunk({
      choices: [{ delta: { reasoning_content: '先想', content: '你' } }],
    }, INCOMPLETE))
    events.push(...acc.ingestChunk({
      choices: [{
        delta: {
          content: '好',
          tool_calls: [
            { index: 1, id: 'c2', function: { name: 'edit_images', arguments: '{"prompt":' } },
            { index: 0, id: 'c1', function: { name: 'generate_images', arguments: '{"prompt":"ca' } },
          ],
        },
      }],
    }, INCOMPLETE))
    events.push(...acc.ingestChunk({
      choices: [{
        delta: { tool_calls: [{ index: 0, function: { arguments: 't"}' } }, { index: 1, function: { arguments: '"dog"}' } }] },
        finish_reason: 'tool_calls',
      }],
    }, INCOMPLETE))
    acc.markDone()
    events.push(...acc.complete(INCOMPLETE))

    assert.equal(acc.content, '你好')
    assert.equal(acc.reasoning, '先想')
    const deltas = events.filter(event => event.type === 'delta')
    assert.deepEqual(deltas[0], { type: 'delta', content: '你', reasoning: '先想' })
    const toolEvent = events.find(event => event.type === 'toolCalls')
    assert.deepEqual(toolEvent.calls.map(call => [call.id, call.name, call.arguments]), [
      ['c1', 'generate_images', '{"prompt":"cat"}'],
      ['c2', 'edit_images', '{"prompt":"dog"}'],
    ])
    assert.equal(events.at(-1).type, 'done')
    assert.equal(events.at(-1).finishReason, 'tool_calls')
    assert.deepEqual(acc.complete(INCOMPLETE), [])
  })

  await t.test('不完整响应 / 非法参数 / 流内错误均抛错', () => {
    const noFinish = new AssistantStreamAccumulator()
    noFinish.markDone()
    assert.throws(() => noFinish.complete(INCOMPLETE), /模型响应未完整结束/)

    const badArgs = new AssistantStreamAccumulator()
    badArgs.ingestChunk({
      choices: [{
        delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'test_model', arguments: 'null' } }] },
        finish_reason: 'tool_calls',
      }],
    }, INCOMPLETE)
    badArgs.markDone()
    assert.throws(() => badArgs.complete(INCOMPLETE), /模型响应未完整结束/)

    const missingName = new AssistantStreamAccumulator()
    missingName.ingestChunk({
      choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { arguments: '{}' } }] }, finish_reason: 'tool_calls' }],
    }, INCOMPLETE)
    missingName.markDone()
    assert.throws(() => missingName.complete(INCOMPLETE), /模型响应未完整结束/)

    const errored = new AssistantStreamAccumulator()
    assert.throws(() => errored.ingestChunk({ error: { message: '上游炸了' } }, INCOMPLETE), /上游炸了/)
    assert.throws(() => errored.ingestChunk({ error: '字符串错误' }, INCOMPLETE), /字符串错误/)
  })

  await t.test('非流式 JSON 响应一次性完成', () => {
    const acc = new AssistantStreamAccumulator()
    const events = acc.ingestCompletion({
      choices: [{
        message: {
          content: '直接回答',
          tool_calls: [{ id: 'c1', function: { name: 'list_models', arguments: '{}' } }],
        },
        finish_reason: 'tool_calls',
      }],
    }, INCOMPLETE)
    assert.equal(events[0].type, 'delta')
    assert.equal(events[0].content, '直接回答')
    assert.equal(events[1].type, 'toolCalls')
    assert.equal(events[2].type, 'done')
  })
})

test('settings_helpers_and_history_filter', async t => {
  await t.test('19 个工具 ID 唯一且与桌面端集合对齐', () => {
    const ids = MOBILE_ASSISTANT_TOOLS.map(tool => tool.id)
    assert.equal(ids.length, 19)
    assert.equal(new Set(ids).size, 19)
    assert.ok(ids.includes('generate_images'))
    assert.ok(ids.includes('edit_images'))
    assert.ok(ids.includes('read_attachment'))
    assert.equal(mobileToolById('import_account_file').kind, 'write')
    assert.equal(mobileToolById('nope'), undefined)
  })

  await t.test('思考等级标签', () => {
    assert.deepEqual(REASONING_LEVELS, ['off', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])
    assert.equal(reasoningLevelLabel(null), '')
    assert.equal(reasoningLevelLabel('xhigh'), 'xHigh')
    assert.equal(reasoningLevelLabel('low'), 'Low')
  })

  await t.test('filterSessions 按标题 / 模型 / id 过滤', () => {
    const list = [
      { id: 's1', title: '部署排错', model: 'gpt-5' },
      { id: 's2', title: '写代码', model: 'claude' },
    ]
    assert.equal(filterSessions(list, '  ').length, 2)
    assert.deepEqual(filterSessions(list, '排错').map(item => item.id), ['s1'])
    assert.deepEqual(filterSessions(list, 'CLAUDE').map(item => item.id), ['s2'])
    assert.deepEqual(filterSessions(list, 's1').map(item => item.id), ['s1'])
  })
})
