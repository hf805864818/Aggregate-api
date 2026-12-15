// 手机端「Agent 配置」纯逻辑层（G-02）。
//
// 只放不依赖 React / DOM 的类型、校验、筛选、负载构造与展示辅助：
// 页面（agent-config-view.tsx 等）和单测（test/agent-config.test.mjs）共用这一份，
// 保证「手机上填出来的请求」与桌面端 agent-state.ts / agent-profile-dialog.tsx 同形。
// 服务端契约见 desktop-tauri/src-tauri/server/src/server/api/agents.rs 与 agent_resources.rs。

import { t } from './i18n'

export type AgentModel = {
  id: string
  name: string
  contextWindow?: number | null
  maxOutputTokens?: number | null
  supportsTools?: boolean | null
  supportsImages?: boolean | null
  supportsVideo?: boolean | null
  supportsReasoning?: boolean | null
  reasoningLevels: string[]
  effort: string
}

export type AgentProfile = {
  id: string
  name: string
  kind: string
  protocol: string
  baseUrl: string
  model: string
  provider: string
  effort: string
  enabled: boolean
  default: boolean
  note: string
  models: AgentModel[]
  claudeModels: { opus: string; sonnet: string; haiku: string; subagent: string }
  authMode: string
  apiKey: string
  envKey: string
  gatewayKeyId: string
  hasApiKey?: boolean
  schemaVersion?: number
  sourceId?: string
  inFile?: boolean
  validationError?: string | null
  editable?: boolean
  deletable?: boolean
  updatedAt?: number
  liveId?: string | null
  savedIds?: string[]
  status?: 'active' | 'enabled' | 'disabled' | 'available' | 'inactive'
}

export type AgentClient = {
  resources?: ResourceCapabilities
  id: string
  name: string
  vendor: string
  hue: number
  letter: string
  icon: string
  iconFull: boolean
  configPath: string
  resolvedPath: string
  pathOverride: string
  configTargets?: Array<{ path: string; label: string; profile: string; version: string; layout: 'legacy' | 'profile' }>
  configLayout?: 'legacy' | 'profile' | ''
  format: string
  configMode: 'single' | 'providers' | 'models' | 'readonly'
  protocol: string
  protocols: string[]
  installed: boolean
  detected: boolean
  detectionState: 'missing' | 'uninitialized' | 'read_error' | 'unsupported' | 'ready'
  evidence: string[]
  version: string
  writable: boolean
  supportsModels: boolean
  modelFields?: Array<keyof AgentModel>
  supportsEffort: boolean
  supportsDefault: boolean
  supportsToggle: boolean
  supportsGateway: boolean
  supportsEnvKey: boolean
  supportNote: string
  docsUrl: string
  needsRestart: boolean
  configurations: AgentProfile[]
  profiles: AgentProfile[]
  live: AgentProfile[]
  readError: string | null
  storeError: string | null
  viaGateway: boolean
  activeId: string | null
  revision: string
  nativeRevision?: string | null
  applied: {
    canUndo?: boolean
    canDisconnect?: boolean
    modifiedExternally?: boolean
    pendingRecovery?: boolean
    appliedAt?: number
    backupId?: string
    error?: string
  }
}

export type AgentPreview = {
  token: string
  hasChanges: boolean
  profileId: string
  warnings: string[]
  files: Array<{
    path: string
    before: string
    text: string
    changed: boolean
    created: boolean
    deleted: boolean
    diff: Array<{ kind: 'same' | 'added' | 'removed'; text: string; oldLine?: number; newLine?: number }>
  }>
}

export type AgentGatewayKey = { id: string; name: string; allowedModels: string[]; allowedProviders?: string[]; key?: string }

export type AgentPayload = {
  clients: AgentClient[]
  gateway: { baseUrl: string; requiresKey: boolean; keys: AgentGatewayKey[]; defaultModel?: string }
  detectedAt: number
  host: { name: string }
  applied?: { changed?: boolean; verified?: boolean; needsRestart?: boolean; error?: string }
  imported?: { clientId?: string; count?: number }
  restored?: { changed?: boolean; verified?: boolean }
}

export type AgentOperation =
  | 'apply'
  | 'default'
  | 'restore'
  | 'disconnect'
  | 'native-edit'
  | 'native-delete'
  | 'config-use'
  | 'config-disable'
  | 'config-edit'
  | 'config-delete'
  | 'config-save-use'

export type ResourceKind = 'prompt' | 'skills' | 'mcp'
export type ResourceCapabilities = { prompt: boolean; skills: boolean; mcp: boolean; note: string }
export type PromptResource = { path: string; exists: boolean; content: string; revision: string }
export type SkillResource = { id: string; name: string; description?: string; path: string; revision: string; linked: boolean }
export type SkillsResource = { roots: string[]; items: SkillResource[] }
export type McpResource = {
  path: string
  revision: string
  servers: Array<{ name: string; endpoint: string; config: Record<string, unknown>; editable?: boolean; deletable?: boolean }>
}
export type ResourcePreview = {
  token: string
  hasChanges: boolean
  warnings: string[]
  files: Array<{ path: string; before: string; text: string; diff: Array<{ kind: string; text: string }> }>
}

export type CatalogModel = AgentModel & {
  label: string
  routingGroup?: boolean
  memberCount?: number
  groupSummary?: string
}

export type AgentFilter = 'all' | 'via' | 'direct' | 'missing'
export type ClaudeTierKey = 'opus' | 'sonnet' | 'haiku' | 'subagent'

export type LocalDirectAgent = {
  id: string
  packId?: string
  name: string
  description?: string
  version?: string
  enabled: boolean
  detected: boolean
  requests?: number
  totalTokens?: number
  lastTs?: number
  lastError?: string | null
}

export type LocalDirectStatus = {
  enabled: boolean
  pollIntervalSecs?: number
  syncing?: boolean
  lastSyncAt?: number
  lastInserted?: number
  lastDedupedExisting?: number
  lastDedupedGateway?: number
  lastError?: string | null
  agents?: LocalDirectAgent[]
}

export const AGENT_MODEL_LIMIT = 200

/* ─── 展示标签 ─────────────────────────────────────────────── */

export function protocolLabel(value: string): string {
  return {
    anthropic: 'Anthropic Messages',
    responses: 'OpenAI Responses',
    openai_chat: 'OpenAI Chat Completions',
    gemini: 'Gemini API',
    'google-interactions': 'Google Interactions',
    native: t('客户端原生配置'),
  }[value] || value
}

export function kindLabel(value: string): string {
  return { gateway: t('本网关'), official: t('自定义服务'), relay: t('自定义服务'), local: t('自定义服务') }[value] || value
}

export function detectionLabel(client: AgentClient): string {
  return {
    missing: t('尚未安装'),
    uninitialized: t('已安装 · 暂无配置'),
    read_error: t('读取配置失败'),
    unsupported: t('仅支持查看'),
    ready: t('已检测 · 暂无配置'),
  }[client.detectionState] || ''
}

export function profileStatusLabel(status?: AgentProfile['status']): string {
  return status === 'active' ? t('使用中') : status === 'enabled' ? t('已启用') : status === 'disabled' ? t('已停用')
    : status === 'inactive' ? t('未使用') : status === 'available' ? t('尚未启用') : ''
}

export function profileIsActive(profile: AgentProfile): boolean {
  return profile.status === 'active' || profile.status === 'enabled'
}

export function configActionLabel(client: AgentClient, profile: AgentProfile): string {
  if (profile.status === 'disabled') return t('启用')
  return client.supportsDefault ? t('使用此配置') : t('添加到客户端')
}

export function gatewayUrlFor(clientId: string, gateway: string, protocol: string): string {
  const base = gateway.replace(/\/+$/, '')
  if (protocol === 'gemini') return clientId === 'zcode' ? `${base}/v1beta` : base
  return protocol === 'anthropic' ? base : `${base}/v1`
}

export function blankModel(): AgentModel {
  return { id: '', name: '', reasoningLevels: [], effort: '' }
}

export function blankProfile(client: AgentClient, gateway: string): AgentProfile {
  const protocol = client.protocols[0] || ''
  return {
    id: `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    name: '',
    kind: client.supportsGateway ? 'gateway' : 'relay',
    protocol,
    baseUrl: client.supportsGateway ? gatewayUrlFor(client.id, gateway, protocol) : '',
    model: '',
    provider: '',
    effort: '',
    enabled: true,
    default: false,
    note: '',
    models: [],
    claudeModels: { opus: '', sonnet: '', haiku: '', subagent: '' },
    authMode: client.id === 'zed' ? 'preserve' : client.supportsGateway ? 'gateway' : 'key',
    apiKey: '',
    envKey: '',
    gatewayKeyId: '',
  }
}

export function cloneProfile(profile: AgentProfile): AgentProfile {
  return structuredClone(profile)
}

/** 主模型变化后只同步「还跟着主模型走」的 Claude 四档，单独调过的档保持不动。 */
export function syncClaudeTiers(tiers: AgentProfile['claudeModels'], previous: string, next: string): AgentProfile['claudeModels'] {
  const follow = (value: string) => (!value || value === previous ? next : value)
  return { opus: follow(tiers.opus), sonnet: follow(tiers.sonnet), haiku: follow(tiers.haiku), subagent: follow(tiers.subagent) }
}

export function detectClaudeDefaultTier(profile: AgentProfile): ClaudeTierKey {
  const tiers: ClaudeTierKey[] = ['opus', 'sonnet', 'haiku', 'subagent']
  const matched = tiers.find(tier => profile.claudeModels[tier] && profile.claudeModels[tier] === profile.model)
  return matched || 'sonnet'
}

/* ─── 客户端筛选与统计 ─────────────────────────────────────── */

export function visibleClients(clients: AgentClient[], query: string, filter: AgentFilter): AgentClient[] {
  const keyword = query.trim().toLowerCase()
  return clients.filter(client => {
    if (filter === 'via' && !client.viaGateway) return false
    if (filter === 'direct' && (!client.detected || client.viaGateway)) return false
    if (filter === 'missing' && client.detected) return false
    return !keyword || `${client.name} ${client.vendor} ${client.configPath}`.toLowerCase().includes(keyword)
  })
}

export function clientCounts(clients: AgentClient[]) {
  const detected = clients.filter(client => client.detected)
  const via = detected.filter(client => client.viaGateway).length
  return {
    all: clients.length,
    detected: detected.length,
    via,
    direct: detected.length - via,
    missing: clients.length - detected.length,
  }
}

export function clientSubtitle(client: AgentClient): string {
  const live = client.configurations.find(profile => profileIsActive(profile))
  if (client.readError) return t('读取配置失败')
  if (client.applied.pendingRecovery) return t('上次应用待恢复')
  if (live) return client.viaGateway ? `${live.name || live.id} · ${t('接入中')}` : (live.name || live.id)
  if (client.configurations.length > 0) return t('尚未启用配置')
  return detectionLabel(client)
}

export function formatDetectedTime(detectedAt: number): string {
  if (!detectedAt) return ''
  try {
    return new Date(detectedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  } catch {
    return ''
  }
}

/* ─── 模型目录与校验 ───────────────────────────────────────── */

const CLIENT_EFFORT_LEVELS: Record<string, string[]> = {
  'claude-code': ['low', 'medium', 'high', 'xhigh'],
  codex: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
  zed: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
  dsh: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
}

export function modelFields(client: AgentClient, profile?: AgentProfile): Array<keyof AgentModel> {
  if (client.modelFields) {
    return client.modelFields.filter(field => client.id !== 'kimi-code' || field !== 'maxOutputTokens' || profile?.protocol === 'anthropic')
  }
  if (client.id === 'claude-code') return []
  if (client.id === 'codex') return ['contextWindow', 'supportsTools', 'supportsImages']
  const defaults: Array<keyof AgentModel> = ['contextWindow', 'maxOutputTokens', 'supportsTools', 'supportsImages', 'supportsReasoning']
  if (client.id === 'kimi-code' && profile?.protocol !== 'anthropic') return defaults.filter(field => field !== 'maxOutputTokens')
  return defaults
}

export function modelLevels(client: AgentClient, levels: string[], protocol?: string): string[] {
  if (client.id === 'opencode' && protocol === 'anthropic') {
    return [...new Set(levels.map(level => (['off', 'disabled'].includes(level) ? 'none' : level))
      .filter(level => ['none', 'low', 'medium', 'high', 'xhigh', 'max'].includes(level)))]
  }
  return [...new Set(levels.map(level => {
    const normalized = client.id === 'dsh'
      ? (['none', 'disabled'].includes(level) ? 'off' : level === 'mid' ? 'medium' : level)
      : (client.id === 'codex' && ['off', 'disabled'].includes(level) ? 'none' : level)
    return normalized
  }).filter(level => !CLIENT_EFFORT_LEVELS[client.id] || CLIENT_EFFORT_LEVELS[client.id].includes(level)))]
}

function validTokenLimit(value?: number | null): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 100_000_000 ? value : null
}

export function normalizeCatalog(raw: unknown): CatalogModel[] {
  const list = Array.isArray(raw) ? raw as Array<Record<string, unknown>> : []
  const seen = new Set<string>()
  const out: CatalogModel[] = []
  for (const item of list) {
    const id = typeof item.id === 'string' ? item.id.trim() : ''
    if (!id || seen.has(id.toLowerCase())) continue
    seen.add(id.toLowerCase())
    const name = typeof item.name === 'string' && item.name ? item.name : id
    const reasoningLevels = Array.isArray(item.reasoningLevels) ? item.reasoningLevels.filter((v): v is string => typeof v === 'string') : []
    const model: CatalogModel = {
      id,
      name,
      contextWindow: validTokenLimit(item.contextWindow as number | null | undefined),
      maxOutputTokens: validTokenLimit(item.maxOutputTokens as number | null | undefined),
      supportsTools: typeof item.supportsTools === 'boolean' ? item.supportsTools : null,
      supportsImages: typeof item.supportsImages === 'boolean' ? item.supportsImages : null,
      supportsVideo: typeof item.supportsVideo === 'boolean' ? item.supportsVideo : null,
      supportsReasoning: typeof item.supportsReasoning === 'boolean' ? item.supportsReasoning : null,
      reasoningLevels,
      effort: typeof item.effort === 'string' ? item.effort : '',
      label: name !== id ? `${id} · ${name}` : id,
      routingGroup: Boolean(item.routingGroup),
      memberCount: typeof item.memberCount === 'number' ? item.memberCount : undefined,
      groupSummary: typeof item.groupSummary === 'string' ? item.groupSummary : undefined,
    }
    out.push(model)
  }
  return out
}

export function catalogModel(client: AgentClient, model: CatalogModel): AgentModel {
  const { label: _l, routingGroup: _rg, memberCount: _mc, groupSummary: _gs, ...configured } = model
  return {
    ...configured,
    contextWindow: validTokenLimit(configured.contextWindow),
    maxOutputTokens: validTokenLimit(configured.maxOutputTokens),
    effort: '',
    reasoningLevels: client.supportsEffort || client.id === 'zcode' ? modelLevels(client, configured.reasoningLevels) : [],
  }
}

export function selectProfileModels(profile: AgentProfile, models: AgentModel[]): Partial<AgentProfile> {
  const selected = models.find(model => model.id === profile.model)?.id || models[0]?.id || ''
  return {
    models,
    model: selected,
    effort: selected === profile.model ? profile.effort : '',
    ...(Object.values(profile.claudeModels).some(Boolean) ? { claudeModels: syncClaudeTiers(profile.claudeModels, profile.model, selected) } : {}),
  }
}

export function fillDefaultProfile(client: AgentClient, profile: AgentProfile, catalog: CatalogModel[], preferred: string): AgentProfile {
  if (client.supportsModels && profile.models.length) {
    return {
      ...profile,
      models: profile.models.map(model => {
        const known = catalog.find(item => item.id === model.id)
        if (!known) return model
        const inferred = catalogModel(client, known)
        return {
          ...model,
          name: model.name === model.id ? inferred.name : model.name,
          contextWindow: model.contextWindow ?? inferred.contextWindow,
          maxOutputTokens: model.maxOutputTokens ?? inferred.maxOutputTokens,
          supportsTools: model.supportsTools ?? inferred.supportsTools,
          supportsImages: model.supportsImages ?? inferred.supportsImages,
          supportsVideo: model.supportsVideo ?? inferred.supportsVideo,
          supportsReasoning: model.supportsReasoning ?? inferred.supportsReasoning,
          reasoningLevels: [...new Set([...inferred.reasoningLevels, ...model.reasoningLevels])],
        }
      }),
    }
  }
  const selected = catalog.find(model => model.id === profile.model) || catalog.find(model => model.id === preferred)
    || catalog.find(model => model.supportsTools === true) || catalog[0]
  if (!selected) return profile
  return {
    ...profile,
    model: selected.id,
    ...(client.supportsModels ? { models: [catalogModel(client, selected)] } : {}),
    ...(client.id === 'claude-code' ? { claudeModels: syncClaudeTiers(profile.claudeModels, profile.model, selected.id) } : {}),
  }
}

export function validateDraft(client: AgentClient, profile: AgentProfile): string {
  if (!profile.name.trim()) return t('请填写配置名称')
  if (!client.protocols.includes(profile.protocol)) return t('这个客户端不支持所选协议')
  const inherited = !profile.baseUrl && profile.authMode === 'preserve' && Boolean(profile.sourceId)
  if (!inherited) {
    try {
      const url = new URL(profile.baseUrl)
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash) return t('请填写有效的 http 或 https 地址')
    } catch {
      return t('请填写有效的 http 或 https 地址')
    }
  }
  if (profile.authMode === 'key' && !profile.apiKey && !profile.hasApiKey) return t('请填写 API Key')
  if (profile.authMode === 'env' && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(profile.envKey)) return t('请填写有效的环境变量名')

  if (client.id === 'claude-code') {
    const hasTier = Object.values(profile.claudeModels).some(value => value.trim())
    if (!inherited && !profile.model.trim() && !hasTier) return t('请至少为一个档位选择映射模型或路由组')
    if (profile.models.length > AGENT_MODEL_LIMIT) return t('最多选择 {n} 个模型', { n: AGENT_MODEL_LIMIT })
    const ids = new Set<string>()
    for (const model of profile.models) {
      if (!model.id.trim() || ids.has(model.id.trim())) return t('模型 ID 不能为空或重复')
      ids.add(model.id.trim())
      if (model.effort && model.effort !== 'default' && !modelLevels(client, model.reasoningLevels, profile.protocol).includes(model.effort)) return t('模型或客户端不支持所选思考等级')
    }
    return ''
  }

  if (client.supportsModels && !(client.id === 'codex' && inherited && !profile.models.length)) {
    if (!profile.models.length) return t('请至少添加一个模型')
    if (profile.models.length > AGENT_MODEL_LIMIT) return t('最多选择 {n} 个模型', { n: AGENT_MODEL_LIMIT })
    const fields = modelFields(client, profile)
    const checksContext = fields.includes('contextWindow')
    const checksOutput = fields.includes('maxOutputTokens')
    const ids = new Set<string>()
    for (const model of profile.models) {
      if (!model.id.trim() || ids.has(model.id.trim())) return t('模型 ID 不能为空或重复')
      ids.add(model.id.trim())
      if (model.effort && model.effort !== 'default' && !modelLevels(client, model.reasoningLevels, profile.protocol).includes(model.effort)) return t('模型或客户端不支持所选思考等级')
      if (['zed', 'kimi-code', 'crush'].includes(client.id) && !model.contextWindow) return t('这个客户端需要填写模型上下文窗口')
      if (client.id === 'crush' && (model.maxOutputTokens == null || model.supportsImages == null || model.supportsReasoning == null)) return t('Crush 需要明确填写输出上限、图片与思考能力')
      const tokenValues = [
        ...(checksContext ? [model.contextWindow] : []),
        ...(checksOutput ? [model.maxOutputTokens] : []),
      ]
      if (tokenValues.some(value => value != null && (!Number.isInteger(value) || value < 1 || value > 100_000_000))) return t('Token 上限必须是 1 到 1 亿之间的整数')
    }
    if (client.supportsDefault && !profile.models.some(model => model.id === profile.model)) return t('默认模型必须来自模型列表')
  } else if (client.supportsDefault && !profile.model && !inherited) {
    return t('请填写模型 ID')
  }
  return ''
}

export function profileSignature(profile: AgentProfile): string {
  return JSON.stringify(profile)
}

export function collectUnavailableModels(profile: AgentProfile, catalog: CatalogModel[], client: AgentClient): string[] {
  if (profile.kind !== 'gateway' || profile.authMode !== 'gateway') return []
  const raw = client.id === 'claude-code'
    ? [profile.model, ...Object.values(profile.claudeModels), ...profile.models.map(m => m.id)]
    : client.supportsModels
      ? [profile.model, ...profile.models.map(m => m.id)]
      : [profile.model]
  const ids = [...new Set(raw.map(id => id.trim()).filter(Boolean))]
  const allowed = new Set(catalog.map(item => item.id.toLowerCase()))
  return ids.filter(id => !allowed.has(id.toLowerCase()))
}

/** Claude Code 提交前归一化：默认启动档落到四档/主模型，并确保它在 /model 菜单模型列表里。 */
export function prepareClaudeForSubmit(source: AgentProfile, defaultTier: ClaudeTierKey, catalog: CatalogModel[], client: AgentClient): AgentProfile {
  if (client.id !== 'claude-code') return source
  const fallbackModel = source.claudeModels[defaultTier] || source.model || source.claudeModels.sonnet
    || source.claudeModels.opus || source.claudeModels.haiku || source.claudeModels.subagent || ''
  let nextModels = source.models
  if (nextModels.length > 0 && fallbackModel && !nextModels.some(m => m.id === fallbackModel)) {
    const fromCatalog = catalog.find(item => item.id === fallbackModel)
    const entry = fromCatalog ? catalogModel(client, fromCatalog) : { id: fallbackModel, name: fallbackModel, reasoningLevels: [], effort: '' }
    nextModels = [entry, ...nextModels]
  }
  return { ...source, model: fallbackModel, models: nextModels }
}

/* ─── 请求负载构造（与桌面 agent-state.ts 同形） ───────────── */

export function buildSaveConfigurationPayload(client: AgentClient, profile: AgentProfile, creating: boolean) {
  return {
    clientId: client.id,
    action: 'config-save',
    profile,
    profileId: creating ? '' : profile.id,
    liveId: profile.liveId || '',
    revision: client.revision,
    nativeRevision: client.nativeRevision,
    configPath: client.configPath,
  }
}

export function buildRemoveConfigurationPayload(client: AgentClient, profile: AgentProfile) {
  return {
    clientId: client.id,
    action: 'config-remove',
    profileId: profile.id,
    liveId: profile.liveId || '',
    revision: client.revision,
    nativeRevision: client.nativeRevision,
    configPath: client.configPath,
  }
}

export function buildSavePathPayload(client: AgentClient, configPath: string) {
  return { clientId: client.id, action: 'path', configPath }
}

export function buildImportPayload(client: AgentClient) {
  return { clientId: client.id, adopt: true, revision: client.revision }
}

export function buildPreviewPayload(client: AgentClient, profile: AgentProfile | undefined, operation: AgentOperation, creating = false) {
  const direct = operation.startsWith('native-') || operation.startsWith('config-')
  return {
    clientId: client.id,
    profileId: creating ? '' : (profile?.id || ''),
    ...(profile ? { profile } : {}),
    operation,
    ...(direct ? { nativeRevision: client.nativeRevision } : {}),
    ...(operation.startsWith('config-') ? { revision: client.revision, liveId: profile?.liveId || '', configPath: client.configPath } : {}),
  }
}

export function buildApplyPayload(
  client: AgentClient,
  profile: AgentProfile,
  operation: AgentOperation,
  preview: AgentPreview,
  creating = false,
) {
  const direct = operation.startsWith('native-') || operation.startsWith('config-')
  return {
    clientId: client.id,
    profileId: creating ? '' : profile.id,
    operation,
    token: preview.token,
    ...(direct ? { profile, nativeRevision: client.nativeRevision } : {}),
    ...(operation.startsWith('config-') ? { revision: client.revision, liveId: profile.liveId || '', configPath: client.configPath } : {}),
  }
}

export function buildRestorePayload(client: AgentClient, operation: AgentOperation, preview: AgentPreview) {
  return { clientId: client.id, operation, token: preview.token }
}

export function operationTitle(client: AgentClient, operation: AgentOperation): string {
  if (operation === 'config-delete' || operation === 'native-delete') return t('删除配置')
  if (operation === 'config-disable') return t('停用配置')
  if (operation === 'config-use') return client.supportsDefault ? t('使用此配置') : t('启用配置')
  if (operation === 'disconnect') return t('解除接入本网关')
  if (operation === 'restore') return t('撤销上次应用')
  if (operation === 'default') return t('应用并设为默认')
  if (operation === 'config-edit') return t('保存配置')
  if (operation === 'config-save-use') return t('保存并应用')
  return t('应用到客户端')
}

export function operationConfirmLabel(operation: AgentOperation): string {
  if (operation === 'config-delete' || operation === 'native-delete') return t('确认删除')
  if (operation === 'config-disable') return t('确认停用')
  if (operation === 'config-use') return t('确认使用')
  if (operation === 'config-edit') return t('确认保存')
  return t('确认应用')
}

export function previewCanConfirm(preview: AgentPreview | null, operation: AgentOperation): boolean {
  if (!preview) return false
  if (operation.startsWith('config-') || operation === 'restore' || operation === 'disconnect') return true
  return preview.hasChanges
}

/* ─── 资源（提示词 / Skills / MCP） ───────────────────────── */

export function resourceBasePath(clientId: string): string {
  return `/api/agents/${encodeURIComponent(clientId)}/resources`
}

export function resourceKindLabel(kind: ResourceKind): string {
  return kind === 'prompt' ? t('提示词') : kind === 'skills' ? 'Skill' : 'MCP'
}

export function buildPromptResourcePayload(content: string, revision: string) {
  return { kind: 'prompt', revision, delete: false, content }
}

export function buildSkillPayload(input: {
  creating: boolean
  name?: string
  id?: string
  revision: string
  content: string
  deleting?: boolean
}) {
  if (input.deleting) return { kind: 'skills', id: input.id || '', revision: input.revision, delete: true }
  return {
    kind: 'skills',
    revision: input.creating ? 'absent' : input.revision,
    delete: false,
    id: input.creating ? `0:${(input.name || '').trim()}` : (input.id || ''),
    content: input.content,
  }
}

export function parseMcpDraft(text: string): Record<string, unknown> {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (failure) {
    throw new Error(failure instanceof Error ? failure.message : String(failure))
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(t('MCP 配置必须是 JSON 对象'))
  return parsed as Record<string, unknown>
}

export function buildMcpPayload(input: {
  creating: boolean
  name: string
  revision: string
  draft: string
  deleting?: boolean
}) {
  if (input.deleting) return { kind: 'mcp', name: input.name.trim(), revision: input.revision, delete: true }
  return { kind: 'mcp', revision: input.revision, delete: false, name: input.name.trim(), config: parseMcpDraft(input.draft) }
}

export function mcpTemplate(clientId: string): Record<string, unknown> {
  if (clientId === 'opencode') return { type: 'local', command: [''] }
  if (clientId === 'dsh') return { transport: 'stdio', command: '', args: [], toolCallTimeoutMs: 60000, failOnStartupError: false }
  return { command: '', args: [] }
}

export function skillTemplate(): string {
  return '---\nname: my-skill\ndescription: Describe when to use this skill.\n---\n\n'
}

export function previewFileStatus(file: AgentPreview['files'][number]): string {
  return file.created ? t('新建文件') : file.deleted ? t('删除新建文件') : file.changed ? t('有改动') : t('无改动')
}

export function diffLinesForDisplay(file: AgentPreview['files'][number]) {
  return file.diff.map(line => ({
    ...line,
    sign: line.kind === 'added' ? '+' : line.kind === 'removed' ? '−' : ' ',
  }))
}

export function resourceDiffText(file: ResourcePreview['files'][number]): string {
  return file.diff.filter(line => line.kind !== 'same').map(line => `${line.kind === 'added' ? '+' : '−'} ${line.text}`).join('\n')
}

/* ─── 本机直连采集（服务器侧） ─────────────────────────────── */

export function buildLocalDirectPatch(input: { enabled?: boolean; agentId?: string; agentEnabled?: boolean }) {
  if (typeof input.enabled === 'boolean') return { enabled: input.enabled }
  if (input.agentId && typeof input.agentEnabled === 'boolean') {
    return { agents: { [input.agentId]: { enabled: input.agentEnabled } } }
  }
  return {}
}

export function summarizeLocalDirect(status: LocalDirectStatus | null): string {
  if (!status) return ''
  if (!status.enabled) return t('本机直连采集已关闭')
  const agents = status.agents || []
  const enabled = agents.filter(agent => agent.enabled).length
  return t('已开启 · {n} 个采集插件', { n: enabled })
}
