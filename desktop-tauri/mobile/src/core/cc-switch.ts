/**
 * 网关 Key → CC Switch 导入链接（G-18）的纯逻辑。
 * 与桌面 `keys/keys-cc-switch-modal.tsx` 的规则一致：
 *   · 链接格式 `ccswitch://v1/import?resource=provider&app=...&name=...&endpoint=...&apiKey=...`
 *   · Claude Code 额外支持 model / sonnetModel / opusModel / haikuModel
 *   · 预览可脱敏（前 8 后 4），复制/打开使用完整 Key
 */

export type CcSwitchAppId = 'claude' | 'codex' | 'gemini' | 'opencode' | 'openclaw'

export type CcSwitchAppMeta = {
  id: CcSwitchAppId
  label: string
  endpointSuffix: string
  protocolHint: string
}

export const CC_SWITCH_APPS: readonly CcSwitchAppMeta[] = [
  { id: 'claude', label: 'Claude Code', endpointSuffix: '', protocolHint: 'Anthropic' },
  { id: 'codex', label: 'Codex', endpointSuffix: '/v1', protocolHint: 'OpenAI Responses' },
  { id: 'gemini', label: 'Gemini CLI', endpointSuffix: '', protocolHint: 'Gemini Native' },
  { id: 'opencode', label: 'OpenCode', endpointSuffix: '/v1', protocolHint: 'OpenAI' },
  { id: 'openclaw', label: 'OpenClaw', endpointSuffix: '/v1', protocolHint: 'OpenAI' },
]

export type CcSwitchKeyEntry = {
  name?: string
  key?: string
  masked?: string
  enabled?: boolean
  expired?: boolean
  expiresAt?: number | null
  allowedProviders?: string[]
  allowedAccounts?: string[]
  allowedRoutingGroups?: string[]
  allowedModels?: string[]
  providerListMode?: 'allow' | 'deny'
  accountListMode?: 'allow' | 'deny'
  routingGroupListMode?: 'allow' | 'deny'
  modelListMode?: 'allow' | 'deny'
}

export type CcSwitchRoutingGroup = { id: string; name: string; model: string }
export type CcSwitchAccount = { id: string; provider?: string }

export function maskSecret(secret: string): string {
  if (!secret) return ''
  if (secret.length <= 12) return '••••••••'
  return `${secret.slice(0, 8)}••••••••${secret.slice(-4)}`
}

export function defaultCcSwitchName(entryName?: string): string {
  const keyName = (entryName || '').trim()
  return keyName ? `Agent2API · ${keyName}` : 'Agent2API'
}

export function ccSwitchEndpoint(base: string, app: CcSwitchAppId): string {
  const clean = (base || '').trim().replace(/\/+$/, '')
  const meta = CC_SWITCH_APPS.find(item => item.id === app) || CC_SWITCH_APPS[0]
  return `${clean}${meta.endpointSuffix}`
}

export function buildCcSwitchDeepLink(options: {
  app: CcSwitchAppId
  name: string
  endpoint: string
  apiKey: string
  model?: string
  haikuModel?: string
  sonnetModel?: string
  opusModel?: string
  maskKey?: boolean
}): string {
  const params = new URLSearchParams()
  params.set('resource', 'provider')
  params.set('app', options.app)
  params.set('name', options.name.trim() || 'Agent2API')
  if (options.endpoint.trim()) {
    params.set('endpoint', options.endpoint.trim().replace(/\/+$/, ''))
  }
  if (options.apiKey.trim()) {
    params.set('apiKey', options.maskKey ? maskSecret(options.apiKey.trim()) : options.apiKey.trim())
  }
  if (options.model?.trim()) params.set('model', options.model.trim())
  if (options.app === 'claude') {
    if (options.sonnetModel?.trim()) params.set('sonnetModel', options.sonnetModel.trim())
    if (options.opusModel?.trim()) params.set('opusModel', options.opusModel.trim())
    if (options.haikuModel?.trim()) params.set('haikuModel', options.haikuModel.trim())
  }
  return `ccswitch://v1/import?${params.toString()}`
}

/**
 * 收集当前 Key 可导入 CC Switch 的模型（移植桌面 collectAllowedModels）：
 * 路由组模型 → 模型白名单 → 按提供商/账号收集，遵守各维度白/黑名单与模型过滤。
 */
export function collectCcSwitchModels(
  entry: CcSwitchKeyEntry,
  routingGroups: readonly CcSwitchRoutingGroup[],
  accounts: readonly CcSwitchAccount[],
  modelsByProvider: Record<string, string[]> | null | undefined,
): Array<{ id: string; label: string }> {
  const table = modelsByProvider || {}
  const result: Array<{ id: string; label: string }> = []
  const seen = new Set<string>()
  const push = (id: string, label?: string) => {
    const trimmed = id.trim()
    if (!trimmed || seen.has(trimmed)) return
    seen.add(trimmed)
    result.push({ id: trimmed, label: label || trimmed })
  }

  const allowedGroups = Array.isArray(entry.allowedRoutingGroups) ? entry.allowedRoutingGroups : []
  const allowedProviders = Array.isArray(entry.allowedProviders) ? entry.allowedProviders : []
  const allowedAccounts = Array.isArray(entry.allowedAccounts) ? entry.allowedAccounts : []
  const allowedModels = Array.isArray(entry.allowedModels) ? entry.allowedModels : []
  const groupDeny = entry.routingGroupListMode === 'deny'
  const providerDeny = entry.providerListMode === 'deny'
  const accountDeny = entry.accountListMode === 'deny'
  const modelDeny = entry.modelListMode === 'deny'
  const hasGroupAllow = allowedGroups.length > 0 && !groupDeny
  const hasModelAllow = allowedModels.length > 0 && !modelDeny
  const hasModelDeny = allowedModels.length > 0 && modelDeny
  const deniedModelSet = new Set(hasModelDeny ? allowedModels.map(m => m.toLowerCase()) : [])
  const isModelAllowed = (m: string) => {
    if (hasModelAllow) return allowedModels.some(item => item.toLowerCase() === m.toLowerCase())
    if (hasModelDeny) return !deniedModelSet.has(m.toLowerCase())
    return true
  }

  const groupSource = allowedGroups.length > 0
    ? routingGroups.filter(g => (groupDeny ? !allowedGroups.includes(g.id) : allowedGroups.includes(g.id)))
    : routingGroups
  for (const group of groupSource) {
    if (group.model && (!groupDeny || isModelAllowed(group.model))) {
      push(group.model, `${group.model}（${group.name}）`)
    }
  }
  if (hasGroupAllow && allowedModels.length === 0) return result
  if (hasModelAllow) {
    for (const model of allowedModels) push(model)
    return result
  }

  const providerAllowSet = new Set(!providerDeny ? allowedProviders : [])
  const providerDenySet = new Set(providerDeny ? allowedProviders : [])
  if (!accountDeny && allowedAccounts.length > 0) {
    for (const accId of allowedAccounts) {
      const acc = accounts.find(a => a.id === accId)
      if (acc?.provider && !providerDenySet.has(acc.provider)) providerAllowSet.add(acc.provider)
    }
  }
  if (providerAllowSet.size > 0) {
    for (const provider of providerAllowSet) {
      if (providerDenySet.has(provider)) continue
      for (const model of table[provider] || []) {
        if (isModelAllowed(model)) push(model)
      }
    }
  } else {
    for (const [provider, list] of Object.entries(table)) {
      if (providerDenySet.has(provider)) continue
      for (const model of list || []) {
        if (isModelAllowed(model)) push(model)
      }
    }
  }
  return result
}

export function ccSwitchImportBlockReason(entry: CcSwitchKeyEntry, now = Date.now()): 'disabled' | 'expired' | 'no-key' | null {
  if (entry.enabled === false) return 'disabled'
  if (entry.expired === true || (typeof entry.expiresAt === 'number' && entry.expiresAt > 0 && entry.expiresAt <= now)) {
    return 'expired'
  }
  if (!(entry.key || '').trim()) return 'no-key'
  return null
}
