// 手机端「特殊请求路由」纯逻辑单测（G-14）：压缩 / 标题 / 图片兼容。
// 跑法：node --test desktop-tauri/mobile/test/routing-special.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'

register('./ts-resolve-hook.mjs', import.meta.url)

const {
  addVisionTarget,
  buildVisionSaveConfig,
  compactModelLabel,
  compactModelOptions,
  compactRuleError,
  dedupeModelIds,
  isDirtyJson,
  modelKey,
  moveVisionTarget,
  newCompactRule,
  newTitleRule,
  normalizeVisionTargets,
  parseVisionTargetKey,
  parseVisionTargetKeyToTarget,
  removeVisionTarget,
  titleClientLabel,
  toggleTitleClient,
  toggleVisionModelRef,
  validateCompactConfig,
  validateTitleConfig,
  validateVisionConfig,
  visionModelLabel,
  visionModelRefKey,
  visionTargetCandidates,
  visionTargetFromModel,
  visionTargetKey,
} = await import('../src/core/routing-special.ts')

const models = [
  { id: 'deepseek-chat', name: 'DeepSeek Chat', provider: 'workbuddy', providerLabel: 'WorkBuddy' },
  { id: 'DEEPSEEK-CHAT', name: '重复项', provider: 'other', providerLabel: 'Other' },
  { id: 'glm-4.7', name: 'GLM 4.7', provider: 'zhipu', providerLabel: '智谱' },
  { id: 'gpt-5.2', name: 'GPT 5.2', provider: 'openai', providerLabel: 'OpenAI' },
]

const visionModels = [
  { provider: 'openai', providerLabel: 'OpenAI', model: 'gpt-5.2', name: 'GPT 5.2', capabilities: { supportsImages: true } },
  { provider: 'openai', providerLabel: 'OpenAI', model: 'gpt-5.2', name: '重复', capabilities: { supportsImages: true } },
  { provider: 'zhipu', providerLabel: '智谱', model: 'glm-4.7v', name: 'GLM Vision', capabilities: { supportsImages: false } },
  { provider: 'gemini', providerLabel: 'Gemini', model: 'gemini-pro', name: 'Gemini Pro', capabilities: { supportsImages: true } },
]

const blankVision = () => ({
  enabled: true,
  assist: { models: [], source: 'shared', target: null, reuseResults: true },
  reroute: { models: [], preferCurrentRoute: true, fallback: 'stop', targets: [] },
  unknownCapability: 'try_original',
  timeoutSeconds: 30,
})

test('routing_special_compact_validation_and_rules', () => {
  assert.equal(modelKey(' DeepSeek-Chat '), 'deepseek-chat')
  assert.deepEqual(dedupeModelIds(models), ['deepseek-chat', 'glm-4.7', 'gpt-5.2'])
  assert.equal(newCompactRule([{ id: 'zcode' }]).client, 'zcode')
  assert.equal(compactRuleError({ client: 'zcode', source: '', target: 'glm-4.7', enabled: true }), 'compact_source_required')
  assert.equal(compactRuleError({ client: 'zcode', source: 'glm-4.7', target: '', enabled: true }), 'compact_target_required')
  assert.equal(compactRuleError({ client: 'zcode', source: ' deepseek-chat', target: 'glm-4.7', enabled: true }), 'compact_model_invalid')
  assert.equal(
    compactRuleError({ client: 'zcode', source: 'DeepSeek-Chat', target: 'deepseek-chat', enabled: true }),
    'compact_same_model',
  )
  const config = {
    enabled: true,
    rules: [
      { client: 'zcode', source: 'deepseek-chat', target: 'glm-4.7', enabled: true },
      { client: 'zcode', source: 'DEEPSEEK-CHAT', target: 'gpt-5.2', enabled: true },
    ],
  }
  assert.equal(validateCompactConfig(config), 'compact_duplicate_source')
  assert.equal(validateCompactConfig(config, 1), 'compact_too_many')
  assert.equal(validateCompactConfig({ enabled: true, rules: [config.rules[0]] }), null)
  assert.deepEqual(compactModelOptions(models, 'glm-4.7'), ['deepseek-chat', 'gpt-5.2'])
  assert.deepEqual(compactModelOptions(models, 'glm-4.7', 'glm-4.7'), ['deepseek-chat', 'glm-4.7', 'gpt-5.2'])
  assert.match(compactModelLabel(models, 'deepseek-chat'), /WorkBuddy/)
  assert.equal(compactModelLabel(models, 'missing'), 'missing')
})

test('routing_special_title_validation_toggle_and_labels', () => {
  const clients = ['zcode', 'claude-code', 'codex']
  assert.deepEqual(newTitleRule(), { enabled: true, clients: [], model: '', fallback: 'original' })
  const toggled = toggleTitleClient(newTitleRule(), 'codex')
  assert.deepEqual(toggled.clients, ['codex'])
  assert.deepEqual(toggleTitleClient(toggled, 'codex').clients, [])
  // 总开关开启且规则启用时：必须选客户端与标题模型
  assert.equal(
    validateTitleConfig({ enabled: true, rules: [{ enabled: true, clients: [], model: '', fallback: 'original' }] }, clients),
    'title_rule_clients_required',
  )
  assert.equal(
    validateTitleConfig({ enabled: true, rules: [{ enabled: true, clients: ['codex'], model: ' ', fallback: 'original' }] }, clients),
    'title_rule_model_required',
  )
  // 规则停用后允许半截配置
  assert.equal(
    validateTitleConfig({ enabled: true, rules: [{ enabled: false, clients: [], model: '', fallback: 'original' }] }, clients),
    null,
  )
  assert.equal(
    validateTitleConfig({ enabled: false, rules: [{ enabled: true, clients: [], model: '', fallback: 'original' }] }, clients),
    null,
  )
  assert.equal(
    validateTitleConfig({ enabled: true, rules: [{ enabled: true, clients: ['unknown'], model: 'x', fallback: 'original' }] }, clients),
    'title_rule_client_invalid',
  )
  assert.equal(
    validateTitleConfig({ enabled: true, rules: [{ enabled: true, clients: ['codex', 'codex'], model: 'x', fallback: 'original' }] }, clients),
    'title_rule_client_duplicate',
  )
  assert.equal(
    validateTitleConfig({ enabled: true, rules: [{ enabled: false, clients: ['codex'], model: ' model ', fallback: 'original' }] }, clients),
    'title_rule_model_invalid',
  )
  assert.equal(
    validateTitleConfig({ enabled: true, rules: [{ enabled: true, clients: ['codex'], model: 'glm-4.7', fallback: 'error' }] }, clients),
    null,
  )
  assert.equal(titleClientLabel([{ id: 'codex', label: 'Codex' }], 'codex'), 'Codex')
  assert.equal(titleClientLabel([{ id: 'codex', label: 'Codex' }], 'other'), 'other')
})

test('routing_special_vision_candidates_and_target_helpers', () => {
  const candidates = visionTargetCandidates(visionModels)
  assert.deepEqual(candidates.map(item => `${item.provider}/${item.model}`), ['openai/gpt-5.2', 'gemini/gemini-pro'])
  const target = visionTargetFromModel(candidates[0])
  assert.deepEqual(target, { provider: 'openai', model: 'gpt-5.2', reasoning: '' })
  const key = visionTargetKey(target)
  assert.deepEqual(parseVisionTargetKey(key), { provider: 'openai', model: 'gpt-5.2' })
  assert.equal(parseVisionTargetKey('not-json'), null)
  assert.deepEqual(parseVisionTargetKeyToTarget(key, 'high'), { provider: 'openai', model: 'gpt-5.2', reasoning: 'high' })
  assert.equal(visionModelLabel(visionModels, target), 'OpenAI · gpt-5.2')
  assert.equal(visionModelLabel(visionModels, { provider: 'x', model: 'y' }), 'x · y')
  let targets = addVisionTarget([], target)
  targets = addVisionTarget(targets, target)
  assert.equal(targets.length, 1)
  const second = visionTargetFromModel(candidates[1])
  targets = addVisionTarget(targets, second)
  assert.equal(targets.length, 2)
  assert.equal(moveVisionTarget(targets, 0, 1)[0].provider, 'gemini')
  assert.equal(moveVisionTarget(targets, 0, -1), targets)
  assert.equal(removeVisionTarget(targets, 0)[0].provider, 'gemini')
  assert.equal(addVisionTarget(targets, visionTargetFromModel({ provider: 'z', model: 'z3', providerLabel: 'Z', name: 'Z' }), 2).length, 2)
  assert.deepEqual(normalizeVisionTargets([target, target, { provider: '', model: '', reasoning: '' }]).length, 1)
  const refs = toggleVisionModelRef([], { provider: 'openai', model: 'gpt-5.2' })
  assert.equal(visionModelRefKey(refs[0]), JSON.stringify(['openai', 'gpt-5.2']))
  assert.deepEqual(toggleVisionModelRef(refs, { provider: 'openai', model: 'GPT-5.2' }), [])
})

test('routing_special_vision_validation_blocks_and_accepts', () => {
  const sharedTarget = { provider: 'openai', model: 'gpt-5.2', reasoning: '' }
  assert.equal(validateVisionConfig({ ...blankVision(), timeoutSeconds: 3 }), 'vision_timeout_range')
  assert.equal(validateVisionConfig({ ...blankVision(), timeoutSeconds: 121 }), 'vision_timeout_range')
  assert.equal(validateVisionConfig(blankVision()), null)
  const assistCustom = {
    ...blankVision(),
    assist: { models: [{ provider: 'zhipu', model: 'glm-4.7' }], source: 'custom', target: null, reuseResults: true },
  }
  assert.equal(validateVisionConfig(assistCustom), 'vision_assist_target_required')
  assert.equal(
    validateVisionConfig({ ...assistCustom, assist: { ...assistCustom.assist, target: sharedTarget } }),
    null,
  )
  const assistShared = {
    ...blankVision(),
    assist: { models: [{ provider: 'zhipu', model: 'glm-4.7' }], source: 'shared', target: null, reuseResults: true },
  }
  assert.equal(validateVisionConfig(assistShared), 'vision_shared_missing')
  assert.equal(validateVisionConfig(assistShared, { sharedTarget }), null)
  // 总开关关闭时不要求配全，但结构与范围仍然校验
  assert.equal(validateVisionConfig({ ...assistShared, enabled: false }), null)
  const rerouteBad = {
    ...blankVision(),
    reroute: {
      models: [{ provider: 'zhipu', model: 'glm-4.7' }],
      preferCurrentRoute: false,
      fallback: 'stop',
      targets: [],
    },
  }
  assert.equal(validateVisionConfig(rerouteBad), 'vision_reroute_route_required')
  const rerouteDesignated = {
    ...rerouteBad,
    reroute: { ...rerouteBad.reroute, preferCurrentRoute: true, fallback: 'designated', targets: [] },
  }
  assert.equal(validateVisionConfig(rerouteDesignated), 'vision_reroute_target_required')
  assert.equal(
    validateVisionConfig({
      ...rerouteDesignated,
      reroute: { ...rerouteDesignated.reroute, fallback: 'stop' },
    }),
    null,
  )
  assert.equal(
    validateVisionConfig({
      ...blankVision(),
      reroute: { ...blankVision().reroute, targets: [sharedTarget, sharedTarget] },
    }),
    'vision_target_duplicate',
  )
  assert.equal(
    validateVisionConfig({
      ...blankVision(),
      assist: {
        ...blankVision().assist,
        models: [
          { provider: 'openai', model: 'gpt-5.2' },
          { provider: 'openai', model: 'GPT-5.2' },
        ],
      },
    }),
    'vision_model_duplicate',
  )
})

test('routing_special_vision_save_config_strips_projection_and_rules', () => {
  const config = {
    ...blankVision(),
    rules: [{ enabled: true, models: [], mode: 'assist', source: 'shared', target: null, reuseResults: true, preferCurrentRoute: true, fallback: 'stop', targets: [] }],
    mode: 'assist',
    overrides: [{ provider: 'x', model: 'y', mode: 'off' }],
    assist: {
      models: [{ provider: 'zhipu', model: 'glm-4.7' }, { provider: 'zhipu', model: 'GLM-4.7' }],
      source: 'custom',
      target: { provider: 'openai', model: 'gpt-5.2', reasoning: '' },
      reuseResults: false,
      sharedTarget: { provider: 'old', model: 'old', reasoning: '' },
    },
    reroute: {
      models: [{ provider: 'zhipu', model: 'glm-4.8' }],
      preferCurrentRoute: false,
      fallback: 'designated',
      targets: [{ provider: 'gemini', model: 'gemini-pro', reasoning: '' }],
    },
    unknownCapability: 'compat',
    timeoutSeconds: 45.9,
  }
  const payload = buildVisionSaveConfig(config)
  assert.deepEqual(Object.keys(payload).sort(), [
    'assist', 'enabled', 'reroute', 'timeoutSeconds', 'unknownCapability',
  ])
  assert.deepEqual(Object.keys(payload.assist).sort(), ['models', 'reuseResults', 'source', 'target'])
  assert.equal(payload.assist.models.length, 1)
  assert.equal(payload.assist.reuseResults, false)
  assert.equal(payload.assist.sharedTarget, undefined)
  assert.equal(payload.reroute.fallback, 'designated')
  assert.equal(payload.timeoutSeconds, 45)
  assert.equal(payload.unknownCapability, 'compat')
  assert.equal('rules' in payload, false)
  assert.equal(isDirtyJson({ a: 1 }, { a: 1 }), false)
  assert.equal(isDirtyJson({ a: 1 }, { a: 2 }), true)
})
