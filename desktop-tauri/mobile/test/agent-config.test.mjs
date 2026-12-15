// 手机端「Agent 配置」纯逻辑单测（G-02）。
//
// 跑法（Node ≥ 22.6 自带 TS 类型擦除）：
//   node --test test/agent-config.test.mjs
//
// 覆盖：客户端筛选/统计、配置校验、Claude 四档同步与提交前归一化、
// 模型目录归一化与选择、与桌面同形的 profile/preview/apply/restore 负载、
// 资源（提示词/Skill/MCP）负载与 JSON 校验、本机直连采集开关负载。

import test from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'

register('./ts-resolve-hook.mjs', import.meta.url)

const {
  AGENT_MODEL_LIMIT,
  blankProfile,
  buildApplyPayload,
  buildImportPayload,
  buildLocalDirectPatch,
  buildMcpPayload,
  buildPreviewPayload,
  buildPromptResourcePayload,
  buildRemoveConfigurationPayload,
  buildRestorePayload,
  buildSaveConfigurationPayload,
  buildSavePathPayload,
  buildSkillPayload,
  catalogModel,
  clientCounts,
  clientSubtitle,
  configActionLabel,
  detectClaudeDefaultTier,
  fillDefaultProfile,
  gatewayUrlFor,
  mcpTemplate,
  modelFields,
  modelLevels,
  normalizeCatalog,
  operationConfirmLabel,
  operationTitle,
  prepareClaudeForSubmit,
  previewCanConfirm,
  profileIsActive,
  profileStatusLabel,
  protocolLabel,
  resourceBasePath,
  resourceDiffText,
  selectProfileModels,
  skillTemplate,
  summarizeLocalDirect,
  syncClaudeTiers,
  validateDraft,
  visibleClients,
} = await import('../src/core/agent-config.ts')

function makeClient(overrides = {}) {
  return {
    id: 'codex',
    name: 'Codex',
    vendor: 'OpenAI',
    hue: 200,
    letter: 'C',
    icon: '',
    iconFull: false,
    configPath: '/home/u/.codex/config.toml',
    resolvedPath: '/home/u/.codex/config.toml',
    pathOverride: '',
    format: 'toml',
    configMode: 'models',
    protocol: 'responses',
    protocols: ['responses', 'openai_chat'],
    installed: true,
    detected: true,
    detectionState: 'ready',
    evidence: [],
    version: '1.0.0',
    writable: true,
    supportsModels: true,
    supportsEffort: true,
    supportsDefault: true,
    supportsToggle: false,
    supportsGateway: true,
    supportsEnvKey: true,
    supportNote: '',
    docsUrl: '',
    needsRestart: true,
    configurations: [],
    profiles: [],
    live: [],
    readError: null,
    storeError: null,
    viaGateway: true,
    activeId: null,
    revision: 'rev-1',
    nativeRevision: 'nat-1',
    applied: {},
    ...overrides,
  }
}

function makeProfile(overrides = {}) {
  return {
    id: 'p-1',
    name: '主力',
    kind: 'gateway',
    protocol: 'responses',
    baseUrl: 'http://127.0.0.1:3065/v1',
    model: 'gpt-5',
    provider: '',
    effort: '',
    enabled: true,
    default: false,
    note: '',
    models: [{ id: 'gpt-5', name: 'gpt-5', reasoningLevels: [], effort: '' }],
    claudeModels: { opus: '', sonnet: '', haiku: '', subagent: '' },
    authMode: 'gateway',
    apiKey: '',
    envKey: '',
    gatewayKeyId: '',
    ...overrides,
  }
}

test('agent_client_filter_and_counts_match_desktop', () => {
  const clients = [
    makeClient({ id: 'codex', name: 'Codex', viaGateway: true, detected: true }),
    makeClient({ id: 'claude-code', name: 'Claude Code', vendor: 'Anthropic', viaGateway: false, detected: true, configPath: '/home/u/.claude/settings.json' }),
    makeClient({ id: 'dsh', name: 'DSH', detected: false, detectionState: 'missing', viaGateway: false }),
  ]
  assert.deepEqual(clientCounts(clients), { all: 3, detected: 2, via: 1, direct: 1, missing: 1 })
  assert.deepEqual(visibleClients(clients, '', 'all').map(c => c.id), ['codex', 'claude-code', 'dsh'])
  assert.deepEqual(visibleClients(clients, '', 'via').map(c => c.id), ['codex'])
  assert.deepEqual(visibleClients(clients, '', 'direct').map(c => c.id), ['claude-code'])
  assert.deepEqual(visibleClients(clients, '', 'missing').map(c => c.id), ['dsh'])
  assert.deepEqual(visibleClients(clients, 'claude', 'all').map(c => c.id), ['claude-code'])
  assert.deepEqual(visibleClients(clients, 'SETTINGS.JSON', 'all').map(c => c.id), ['claude-code'])
  assert.equal(visibleClients(clients, '  ', 'all').length, 3)
})

test('agent_status_labels_and_subtitle', () => {
  assert.equal(profileStatusLabel('active'), '使用中')
  assert.equal(profileStatusLabel('enabled'), '已启用')
  assert.equal(profileStatusLabel('disabled'), '已停用')
  assert.equal(profileStatusLabel('inactive'), '未使用')
  assert.equal(profileStatusLabel('available'), '尚未启用')
  assert.equal(profileIsActive({ status: 'active' }), true)
  assert.equal(profileIsActive({ status: 'enabled' }), true)
  assert.equal(profileIsActive({ status: 'available' }), false)
  assert.equal(configActionLabel(makeClient(), makeProfile({ status: 'disabled' })), '启用')
  assert.equal(configActionLabel(makeClient({ supportsDefault: true }), makeProfile({ status: 'available' })), '使用此配置')
  assert.equal(configActionLabel(makeClient({ supportsDefault: false }), makeProfile({ status: 'inactive' })), '添加到客户端')

  const base = makeClient()
  assert.equal(clientSubtitle({ ...base, readError: 'bad', configurations: [] }), '读取配置失败')
  assert.equal(clientSubtitle({ ...base, configurations: [] }), '已检测 · 暂无配置')
  assert.equal(clientSubtitle({ ...base, viaGateway: true, configurations: [makeProfile({ status: 'active', name: '主力', liveId: 'l1' })] }), '主力 · 接入中')
  assert.equal(clientSubtitle({ ...base, configurations: [makeProfile({ status: 'inactive' })] }), '尚未启用配置')
  assert.equal(protocolLabel('anthropic'), 'Anthropic Messages')
  assert.equal(protocolLabel('custom-x'), 'custom-x')
})

test('agent_blank_profile_and_gateway_url', () => {
  assert.equal(gatewayUrlFor('codex', 'http://127.0.0.1:3065/', 'responses'), 'http://127.0.0.1:3065/v1')
  assert.equal(gatewayUrlFor('claude-code', 'http://127.0.0.1:3065/', 'anthropic'), 'http://127.0.0.1:3065')
  assert.equal(gatewayUrlFor('zcode', 'http://g', 'gemini'), 'http://g/v1beta')
  assert.equal(gatewayUrlFor('gemini-cli', 'http://g', 'gemini'), 'http://g')
  const client = makeClient({ supportsGateway: true, protocols: ['responses', 'openai_chat'] })
  const profile = blankProfile(client, 'http://127.0.0.1:3065')
  assert.equal(profile.kind, 'gateway')
  assert.equal(profile.protocol, 'responses')
  assert.equal(profile.baseUrl, 'http://127.0.0.1:3065/v1')
  assert.equal(profile.authMode, 'gateway')
  assert.equal(profile.enabled, true)
  assert.deepEqual(profile.claudeModels, { opus: '', sonnet: '', haiku: '', subagent: '' })
  const custom = blankProfile(makeClient({ supportsGateway: false, protocols: ['openai_chat'] }), '')
  assert.equal(custom.kind, 'relay')
  assert.equal(custom.authMode, 'key')
  assert.equal(custom.baseUrl, '')
  const zed = blankProfile(makeClient({ id: 'zed', supportsGateway: true, protocols: ['anthropic'] }), 'http://g')
  assert.equal(zed.authMode, 'preserve')
})

test('agent_validate_draft_matches_server_rules', () => {
  const client = makeClient()
  assert.equal(validateDraft(client, makeProfile({ name: '  ' })), '请填写配置名称')
  assert.equal(validateDraft(client, makeProfile({ protocol: 'anthropic' })), '这个客户端不支持所选协议')
  assert.equal(validateDraft(client, makeProfile({ baseUrl: 'ftp://x' })), '请填写有效的 http 或 https 地址')
  assert.equal(validateDraft(client, makeProfile({ baseUrl: 'http://u:p@host/v1' })), '请填写有效的 http 或 https 地址')
  assert.equal(validateDraft(client, makeProfile({ authMode: 'key', apiKey: '' })), '请填写 API Key')
  assert.equal(validateDraft(client, makeProfile({ authMode: 'key', apiKey: '', hasApiKey: true })), '')
  assert.equal(validateDraft(client, makeProfile({ authMode: 'env', envKey: 'bad-name' })), '请填写有效的环境变量名')
  assert.equal(validateDraft(client, makeProfile({ authMode: 'env', envKey: 'OPENAI_API_KEY' })), '')
  assert.equal(validateDraft(client, makeProfile({ models: [] })), '请至少添加一个模型')
  assert.equal(validateDraft(client, makeProfile({ models: [{ id: 'gpt-5', name: 'gpt-5', reasoningLevels: [], effort: '' }, { id: 'gpt-5', name: 'dup', reasoningLevels: [], effort: '' }] })), '模型 ID 不能为空或重复')
  assert.equal(validateDraft(client, makeProfile({ models: [{ id: 'gpt-5', name: 'gpt-5', reasoningLevels: [], effort: '' }], model: 'other' })), '默认模型必须来自模型列表')
  assert.equal(validateDraft(client, makeProfile({ models: [{ id: 'gpt-5', name: 'gpt-5', reasoningLevels: [], effort: '' }], model: 'gpt-5' })), '')

  const tooMany = Array.from({ length: AGENT_MODEL_LIMIT + 1 }, (_, i) => ({ id: `m-${i}`, name: `m-${i}`, reasoningLevels: [], effort: '' }))
  assert.equal(validateDraft(client, makeProfile({ models: tooMany, model: 'm-0' })), '最多选择 200 个模型')

  const claude = makeClient({ id: 'claude-code', supportsModels: true, supportsEffort: true, protocols: ['anthropic'] })
  const raw = makeProfile({ protocol: 'anthropic', baseUrl: 'http://127.0.0.1:3065', models: [], model: '', claudeModels: { opus: '', sonnet: '', haiku: '', subagent: '' } })
  assert.equal(validateDraft(claude, raw), '请至少为一个档位选择映射模型或路由组')
  assert.equal(validateDraft(claude, { ...raw, claudeModels: { opus: 'claude-opus', sonnet: '', haiku: '', subagent: '' } }), '')
  assert.equal(validateDraft(claude, { ...raw, claudeModels: { opus: 'claude-opus', sonnet: '', haiku: '', subagent: '' }, models: [{ id: 'claude-opus', name: 'claude-opus', reasoningLevels: ['low', 'high'], effort: 'bogus' }] }), '模型或客户端不支持所选思考等级')

  const crush = makeClient({ id: 'crush', supportsModels: true })
  assert.equal(validateDraft(crush, makeProfile({ models: [{ id: 'm', name: 'm', reasoningLevels: [], effort: '' }], model: 'm' })), '这个客户端需要填写模型上下文窗口')
  assert.equal(validateDraft(crush, makeProfile({ models: [{ id: 'm', name: 'm', contextWindow: 1000, reasoningLevels: [], effort: '' }], model: 'm' })), 'Crush 需要明确填写输出上限、图片与思考能力')
  const zed = makeClient({ id: 'zed', supportsModels: true })
  assert.equal(validateDraft(zed, makeProfile({ models: [{ id: 'm', name: 'm', reasoningLevels: [], effort: '' }], model: 'm' })), '这个客户端需要填写模型上下文窗口')
  assert.equal(validateDraft(zed, makeProfile({ models: [{ id: 'm', name: 'm', contextWindow: 128000, reasoningLevels: [], effort: '' }], model: 'm' })), '')

  const inherited = makeProfile({ protocol: 'anthropic', baseUrl: '', authMode: 'preserve', sourceId: 'native-1', models: [], model: '' })
  assert.equal(validateDraft(claude, inherited), '')
})

test('agent_claude_tiers_sync_and_prepare', () => {
  const tiers = { opus: 'a', sonnet: 'a', haiku: '', subagent: 'custom' }
  assert.deepEqual(syncClaudeTiers(tiers, 'a', 'b'), { opus: 'b', sonnet: 'b', haiku: 'b', subagent: 'custom' })
  assert.deepEqual(syncClaudeTiers({ opus: '', sonnet: '', haiku: '', subagent: '' }, 'a', 'b'), { opus: 'b', sonnet: 'b', haiku: 'b', subagent: 'b' })

  const claude = makeClient({ id: 'claude-code', supportsModels: true, supportsEffort: true, protocols: ['anthropic'] })
  const profile = makeProfile({
    protocol: 'anthropic',
    baseUrl: 'http://127.0.0.1:3065',
    model: 'claude-sonnet',
    claudeModels: { opus: 'claude-opus', sonnet: 'claude-sonnet', haiku: '', subagent: '' },
    models: [{ id: 'other', name: 'other', reasoningLevels: [], effort: '' }],
  })
  assert.equal(detectClaudeDefaultTier(profile), 'sonnet')
  assert.equal(detectClaudeDefaultTier({ ...profile, model: 'claude-opus', claudeModels: { ...profile.claudeModels, opus: 'claude-opus' } }), 'opus')
  assert.equal(detectClaudeDefaultTier({ ...profile, model: 'x', claudeModels: { opus: '', sonnet: '', haiku: '', subagent: '' } }), 'sonnet')

  const catalog = normalizeCatalog([
    { id: 'claude-opus', name: 'Claude Opus', contextWindow: 200000, maxOutputTokens: 32000, supportsTools: true, supportsReasoning: true, reasoningLevels: ['low', 'medium', 'high'] },
    { id: 'claude-sonnet', name: 'Claude Sonnet', supportsTools: true, reasoningLevels: ['low', 'high'] },
  ])
  const prepared = prepareClaudeForSubmit(profile, 'opus', catalog, claude)
  assert.equal(prepared.model, 'claude-opus')
  assert.deepEqual(prepared.models.map(m => m.id), ['claude-opus', 'other'])
  assert.equal(prepared.models[0].name, 'Claude Opus')
  assert.deepEqual(prepared.models[0].reasoningLevels, ['low', 'medium', 'high'])
  const withoutMenu = prepareClaudeForSubmit({ ...profile, models: [] }, 'opus', catalog, claude)
  assert.equal(withoutMenu.model, 'claude-opus')
  assert.deepEqual(withoutMenu.models, [])
  const nonClaude = prepareClaudeForSubmit(profile, 'opus', catalog, makeClient())
  assert.equal(nonClaude, profile)
})

test('agent_catalog_normalize_and_model_helpers', () => {
  const raw = normalizeCatalog([
    { id: ' gpt-5 ', name: 'GPT-5', contextWindow: 400000, maxOutputTokens: 0, supportsTools: true, supportsImages: false, supportsReasoning: true, reasoningLevels: ['low', 'high', 'off'], effort: 'x' },
    { id: 'GPT-5', name: 'dup' },
    { id: '', name: 'empty' },
    { id: 'route-a', name: 'Route A', routingGroup: true, memberCount: 2, groupSummary: 'a / b', reasoningLevels: [] },
    { id: 'bad', contextWindow: 1e12 },
  ])
  assert.deepEqual(raw.map(m => m.id), ['gpt-5', 'route-a', 'bad'])
  assert.equal(raw[0].label, 'gpt-5 · GPT-5')
  assert.equal(raw[0].contextWindow, 400000)
  assert.equal(raw[0].maxOutputTokens, null)
  assert.equal(raw[1].routingGroup, true)
  assert.equal(raw[1].memberCount, 2)
  assert.equal(raw[2].contextWindow, null)
  assert.equal(raw[2].name, 'bad')
  assert.equal(normalizeCatalog(undefined).length, 0)

  const client = makeClient()
  const converted = catalogModel(client, raw[0])
  assert.equal('label' in converted, false)
  assert.equal(converted.effort, '')
  assert.deepEqual(converted.reasoningLevels, ['low', 'high', 'none'])
  const noEffort = catalogModel(makeClient({ supportsEffort: false }), raw[0])
  assert.deepEqual(noEffort.reasoningLevels, [])

  assert.deepEqual(modelFields(makeClient({ id: 'claude-code' }), makeProfile()), [])
  assert.deepEqual(modelFields(makeClient({ id: 'codex' }), makeProfile()), ['contextWindow', 'supportsTools', 'supportsImages'])
  assert.deepEqual(modelFields(makeClient({ id: 'kimi-code' }), makeProfile({ protocol: 'openai_chat' })), ['contextWindow', 'supportsTools', 'supportsImages', 'supportsReasoning'])
  assert.deepEqual(modelFields(makeClient({ id: 'kimi-code' }), makeProfile({ protocol: 'anthropic' })), ['contextWindow', 'maxOutputTokens', 'supportsTools', 'supportsImages', 'supportsReasoning'])
  assert.deepEqual(modelFields(makeClient({ id: 'x', modelFields: ['contextWindow'] }), makeProfile()), ['contextWindow'])

  assert.deepEqual(modelLevels(makeClient({ id: 'codex' }), ['off', 'disabled', 'low', 'mid', 'ultra', 'weird']), ['none', 'low', 'ultra'])
  assert.deepEqual(modelLevels(makeClient({ id: 'dsh' }), ['disabled', 'none', 'mid', 'high', 'xhigh', 'bogus']), ['off', 'medium', 'high', 'xhigh'])
  assert.deepEqual(modelLevels(makeClient({ id: 'opencode' }), ['disabled', 'low', 'max', 'high'], 'anthropic'), ['none', 'low', 'max', 'high'])
  assert.deepEqual(modelLevels(makeClient({ id: 'opencode' }), ['off', 'mid'], 'openai_chat'), ['off', 'mid'])

  const profile = makeProfile({ models: [{ id: 'gpt-5', name: 'gpt-5', reasoningLevels: [], effort: 'high' }], model: 'gpt-5', effort: 'high', claudeModels: { opus: 'gpt-5', sonnet: '', haiku: '', subagent: '' } })
  const picked = selectProfileModels(profile, [profile.models[0], { id: 'other', name: 'other', reasoningLevels: [], effort: '' }])
  assert.equal(picked.model, 'gpt-5')
  assert.equal(picked.effort, 'high')
  assert.deepEqual(picked.claudeModels, { opus: 'gpt-5', sonnet: 'gpt-5', haiku: 'gpt-5', subagent: 'gpt-5' })
  const removedDefault = selectProfileModels(profile, [{ id: 'other', name: 'other', reasoningLevels: [], effort: '' }])
  assert.equal(removedDefault.model, 'other')
  assert.equal(removedDefault.effort, '')
  assert.deepEqual(removedDefault.claudeModels, { opus: 'other', sonnet: 'other', haiku: 'other', subagent: 'other' })

  const filled = fillDefaultProfile(makeClient(), makeProfile({ models: [], model: '' }), raw, 'missing')
  assert.equal(filled.model, 'gpt-5')
  assert.equal(filled.models.length, 1)
  const filledClaude = fillDefaultProfile(
    makeClient({ id: 'claude-code', supportsModels: true }),
    makeProfile({ protocol: 'anthropic', models: [], model: '', claudeModels: { opus: '', sonnet: '', haiku: '', subagent: '' } }),
    raw,
    'missing',
  )
  assert.equal(filledClaude.model, 'gpt-5')
  assert.deepEqual(filledClaude.claudeModels, { opus: 'gpt-5', sonnet: 'gpt-5', haiku: 'gpt-5', subagent: 'gpt-5' })
})

test('agent_payload_builders_match_desktop_agent_state', () => {
  const client = makeClient({ id: 'codex', revision: 'rev-9', nativeRevision: 'nat-9', configPath: '/c.toml' })
  const profile = makeProfile({ id: 'p-7', liveId: 'live-7' })
  const saved = buildSaveConfigurationPayload(client, profile, true)
  assert.deepEqual(saved, {
    clientId: 'codex',
    action: 'config-save',
    profile,
    profileId: '',
    liveId: 'live-7',
    revision: 'rev-9',
    nativeRevision: 'nat-9',
    configPath: '/c.toml',
  })
  const updated = buildSaveConfigurationPayload(client, profile, false)
  assert.equal(updated.profileId, 'p-7')
  assert.deepEqual(buildRemoveConfigurationPayload(client, profile), {
    clientId: 'codex',
    action: 'config-remove',
    profileId: 'p-7',
    liveId: 'live-7',
    revision: 'rev-9',
    nativeRevision: 'nat-9',
    configPath: '/c.toml',
  })
  assert.deepEqual(buildSavePathPayload(client, '/new.toml'), { clientId: 'codex', action: 'path', configPath: '/new.toml' })
  assert.equal(buildSavePathPayload(client, '').configPath, '')
  assert.deepEqual(buildImportPayload(client), { clientId: 'codex', adopt: true, revision: 'rev-9' })

  const creatingPreview = buildPreviewPayload(client, profile, 'config-save-use', true)
  assert.deepEqual(creatingPreview, {
    clientId: 'codex',
    profileId: '',
    profile,
    operation: 'config-save-use',
    nativeRevision: 'nat-9',
    revision: 'rev-9',
    liveId: 'live-7',
    configPath: '/c.toml',
  })
  const editPreview = buildPreviewPayload(client, profile, 'config-edit', false)
  assert.equal(editPreview.profileId, 'p-7')
  const usePreview = buildPreviewPayload(client, profile, 'config-use')
  assert.equal(usePreview.operation, 'config-use')
  assert.equal(usePreview.profileId, 'p-7')
  const restorePreview = buildPreviewPayload(client, undefined, 'restore')
  assert.deepEqual(restorePreview, { clientId: 'codex', profileId: '', operation: 'restore' })
  const applyPreview = buildPreviewPayload(client, undefined, 'apply')
  assert.equal('nativeRevision' in applyPreview, false)

  const preview = { token: 'tok-1', hasChanges: true, profileId: 'p-7', warnings: [], files: [] }
  assert.deepEqual(buildApplyPayload(client, profile, 'config-edit', preview, false), {
    clientId: 'codex',
    profileId: 'p-7',
    operation: 'config-edit',
    token: 'tok-1',
    profile,
    nativeRevision: 'nat-9',
    revision: 'rev-9',
    liveId: 'live-7',
    configPath: '/c.toml',
  })
  assert.deepEqual(buildApplyPayload(client, profile, 'apply', preview).operation, 'apply')
  assert.equal('nativeRevision' in buildApplyPayload(client, profile, 'apply', preview), false)
  assert.deepEqual(buildRestorePayload(client, 'restore', preview), { clientId: 'codex', operation: 'restore', token: 'tok-1' })
})

test('agent_operation_labels_and_preview_gate', () => {
  const client = makeClient()
  assert.equal(operationTitle(client, 'config-delete'), '删除配置')
  assert.equal(operationTitle(client, 'config-disable'), '停用配置')
  assert.equal(operationTitle(client, 'config-use'), '使用此配置')
  assert.equal(operationTitle(client, 'config-use'), '使用此配置')
  assert.equal(operationTitle(makeClient({ supportsDefault: false }), 'config-use'), '启用配置')
  assert.equal(operationTitle(client, 'restore'), '撤销上次应用')
  assert.equal(operationTitle(client, 'disconnect'), '解除接入本网关')
  assert.equal(operationTitle(client, 'default'), '应用并设为默认')
  assert.equal(operationTitle(client, 'config-edit'), '保存配置')
  assert.equal(operationTitle(client, 'config-save-use'), '保存并应用')
  assert.equal(operationTitle(client, 'apply'), '应用到客户端')
  assert.equal(operationConfirmLabel('config-delete'), '确认删除')
  assert.equal(operationConfirmLabel('config-disable'), '确认停用')
  assert.equal(operationConfirmLabel('config-use'), '确认使用')
  assert.equal(operationConfirmLabel('config-edit'), '确认保存')
  assert.equal(operationConfirmLabel('apply'), '确认应用')

  const noChange = { token: 't', hasChanges: false, profileId: '', warnings: [], files: [] }
  const changed = { ...noChange, hasChanges: true }
  assert.equal(previewCanConfirm(null, 'apply'), false)
  assert.equal(previewCanConfirm(noChange, 'apply'), false)
  assert.equal(previewCanConfirm(changed, 'apply'), true)
  assert.equal(previewCanConfirm(noChange, 'config-delete'), true)
  assert.equal(previewCanConfirm(noChange, 'config-save-use'), true)
  assert.equal(previewCanConfirm(noChange, 'restore'), true)
  assert.equal(previewCanConfirm(noChange, 'disconnect'), true)
})

test('agent_resource_payloads_and_mcp_json', () => {
  assert.equal(resourceBasePath('claude-code'), '/api/agents/claude-code/resources')
  assert.equal(resourceBasePath('a/b c'), '/api/agents/a%2Fb%20c/resources')
  assert.deepEqual(buildPromptResourcePayload('hello', 'rev-1'), { kind: 'prompt', revision: 'rev-1', delete: false, content: 'hello' })
  assert.deepEqual(buildSkillPayload({ creating: true, name: ' my-skill ', revision: '', content: '---\n' }), {
    kind: 'skills', revision: 'absent', delete: false, id: '0:my-skill', content: '---\n',
  })
  assert.deepEqual(buildSkillPayload({ creating: false, id: 'dir:my-skill', revision: 'r2', content: 'x' }), {
    kind: 'skills', revision: 'r2', delete: false, id: 'dir:my-skill', content: 'x',
  })
  assert.deepEqual(buildSkillPayload({ creating: false, id: 'dir:my-skill', revision: 'r2', content: '', deleting: true }), {
    kind: 'skills', id: 'dir:my-skill', revision: 'r2', delete: true,
  })
  assert.deepEqual(buildMcpPayload({ creating: false, name: ' fs ', revision: 'hash', draft: '{"command":"npx","args":[]}' }), {
    kind: 'mcp', revision: 'hash', delete: false, name: 'fs', config: { command: 'npx', args: [] },
  })
  assert.deepEqual(buildMcpPayload({ creating: false, name: 'fs', revision: 'hash', draft: '', deleting: true }), {
    kind: 'mcp', name: 'fs', revision: 'hash', delete: true,
  })
  assert.throws(() => buildMcpPayload({ creating: true, name: 'x', revision: 'r', draft: 'not-json' }))
  assert.throws(() => buildMcpPayload({ creating: true, name: 'x', revision: 'r', draft: '[1,2]' }), /MCP 配置必须是 JSON 对象/)
  assert.deepEqual(mcpTemplate('dsh').transport, 'stdio')
  assert.deepEqual(mcpTemplate('opencode'), { type: 'local', command: [''] })
  assert.deepEqual(mcpTemplate('cursor'), { command: '', args: [] })
  assert.match(skillTemplate(), /^---\nname: my-skill\n/)
  assert.equal(
    resourceDiffText({ path: 'a', before: '', text: '', diff: [{ kind: 'same', text: 'x' }, { kind: 'added', text: 'y' }, { kind: 'removed', text: 'z' }] }),
    '+ y\n− z',
  )
})

test('agent_local_direct_helpers', () => {
  assert.deepEqual(buildLocalDirectPatch({ enabled: false }), { enabled: false })
  assert.deepEqual(buildLocalDirectPatch({ enabled: true }), { enabled: true })
  assert.deepEqual(buildLocalDirectPatch({ agentId: 'codex', agentEnabled: false }), { agents: { codex: { enabled: false } } })
  assert.deepEqual(buildLocalDirectPatch({ agentEnabled: true }), {})
  assert.equal(summarizeLocalDirect(null), '')
  assert.equal(summarizeLocalDirect({ enabled: false }), '本机直连采集已关闭')
  assert.equal(summarizeLocalDirect({ enabled: true, agents: [{ id: 'codex', name: 'Codex', enabled: true, detected: true }, { id: 'claude', name: 'Claude', enabled: false, detected: false }] }), '已开启 · 1 个采集插件')
})
