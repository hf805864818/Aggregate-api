// 手机端自定义提供商高级配置纯逻辑单测（N-08）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'

register('./ts-resolve-hook.mjs', import.meta.url)

const {
  buildImportedProviderModels,
  detectTrailingEndpoint,
  previewCustomEndpointUrl,
} = await import('../src/core/custom-provider-advanced.ts')

test('custom_provider_preview_endpoint_per_protocol', () => {
  assert.equal(previewCustomEndpointUrl('', 'chat_completions'), '')
  assert.equal(
    previewCustomEndpointUrl('https://api.example.com/v1/', 'chat_completions'),
    'https://api.example.com/v1/chat/completions',
  )
  assert.equal(previewCustomEndpointUrl('https://api.anthropic.com', 'anthropic'), 'https://api.anthropic.com/v1/messages')
  assert.equal(previewCustomEndpointUrl('https://api.anthropic.com/v1', 'anthropic'), 'https://api.anthropic.com/v1/messages')
  assert.equal(
    previewCustomEndpointUrl('https://generativelanguage.googleapis.com', 'gemini'),
    'https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent',
  )
  assert.equal(
    previewCustomEndpointUrl('https://api.example.com/v1', 'responses'),
    'https://api.example.com/v1/responses',
  )
  assert.equal(previewCustomEndpointUrl('https://api.example.com/v1', 'images'), 'https://api.example.com/v1/images/generations')
  assert.equal(previewCustomEndpointUrl('https://api.example.com/v1', 'embeddings'), 'https://api.example.com/v1/embeddings')
  assert.equal(previewCustomEndpointUrl('https://api.example.com/v1', 'rerank'), 'https://api.example.com/v1/rerank')
  assert.equal(previewCustomEndpointUrl('https://api.example.com/v1', 'decisions'), 'https://api.example.com/v1/decisions')
  assert.equal(
    previewCustomEndpointUrl('https://api.example.com', 'chat_completions', '?beta=true'),
    'https://api.example.com/chat/completions?beta=true',
  )
  // 未知协议回落 chat_completions
  assert.equal(previewCustomEndpointUrl('https://api.example.com/v1', 'unknown'), 'https://api.example.com/v1/chat/completions')
})

test('custom_provider_detect_trailing_endpoint', () => {
  assert.equal(detectTrailingEndpoint('', 'chat_completions'), null)
  assert.equal(detectTrailingEndpoint('https://api.example.com/v1', 'chat_completions'), null)
  assert.equal(
    detectTrailingEndpoint('https://api.example.com/v1/chat/completions', 'chat_completions'),
    'https://api.example.com/v1',
  )
  assert.equal(
    detectTrailingEndpoint('https://api.example.com/v1/responses/', 'responses'),
    'https://api.example.com/v1',
  )
  assert.equal(
    detectTrailingEndpoint('https://api.anthropic.com/v1/messages', 'anthropic'),
    'https://api.anthropic.com',
  )
  assert.equal(
    detectTrailingEndpoint('https://generativelanguage.googleapis.com/v1beta/models/gemini-pro:generateContent', 'gemini'),
    'https://generativelanguage.googleapis.com',
  )
  assert.equal(
    detectTrailingEndpoint('https://generativelanguage.googleapis.com/v1beta/models', 'gemini'),
    'https://generativelanguage.googleapis.com',
  )
  assert.equal(
    detectTrailingEndpoint('https://api.example.com/v1/embeddings', 'embeddings'),
    'https://api.example.com/v1',
  )
})

test('custom_provider_import_models_filtering', () => {
  const built = buildImportedProviderModels({
    models: [' claude-sonnet-4 ', '', null, 'glm-4.6'],
    modelMappings: [
      { alias: 'claude-sonnet-4[1M]', target: 'claude-sonnet-4' },
      { alias: 'Same', target: 'same' },
      { alias: ' ', target: 'x' },
      { alias: 'a', target: '' },
    ],
  })
  assert.deepEqual(built.models, [
    { id: 'claude-sonnet-4', enabled: true, reasoning: '' },
    { id: 'glm-4.6', enabled: true, reasoning: '' },
  ])
  assert.deepEqual(built.mappings, [
    { alias: 'claude-sonnet-4[1M]', target: 'claude-sonnet-4', enabled: true, reasoning: '' },
  ])
  assert.deepEqual(buildImportedProviderModels({}), { models: [], mappings: [] })
})
