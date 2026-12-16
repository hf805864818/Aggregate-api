/**
 * 手机端「特殊请求路由」纯逻辑（G-14）：
 * 压缩上下文路由 / 标题生成路由 / 图片兼容配置。
 * 与服务端 `config/{compact_routes,title_routes,vision_compat}.rs` 校验口径一致，
 * 不依赖 React / 网络 / i18n，供 node --test 直接导入。
 */

import type {
  CompactConfig,
  CompactRoute,
  RouteModelOption,
  TitleConfig,
  TitleRule,
  VisionConfig,
  VisionModelChoice,
  VisionModelRef,
  VisionTarget,
  VisionView,
} from './api-routing'

export function isDirtyJson(draft: unknown, baseline: unknown): boolean {
  return JSON.stringify(draft) !== JSON.stringify(baseline)
}

export function modelKey(model: string): string {
  return model.trim().toLowerCase()
}

const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/

export function validModelId(model: string): boolean {
  if (!model.trim() || model.trim() !== model) return false
  return Array.from(model).length <= 256 && !CONTROL_CHARS.test(model)
}

export function dedupeModelIds(models: RouteModelOption[]): string[] {
  const seen = new Map<string, string>()
  for (const item of models || []) {
    if (!item?.id) continue
    const key = modelKey(item.id)
    if (!seen.has(key)) seen.set(key, item.id)
  }
  return [...seen.values()]
}

/* ─── 压缩上下文路由 ─────────────────────────────────────── */

export type CompactErrorCode =
  | 'compact_too_many'
  | 'compact_source_required'
  | 'compact_target_required'
  | 'compact_model_invalid'
  | 'compact_same_model'
  | 'compact_duplicate_source'

export function newCompactRule(clients: Array<{ id: string }>): CompactRoute {
  return { client: clients[0]?.id || '', source: '', target: '', enabled: true }
}

export function compactRuleError(rule: CompactRoute): CompactErrorCode | null {
  if (!rule.source.trim()) return 'compact_source_required'
  if (!rule.target.trim()) return 'compact_target_required'
  if (!validModelId(rule.source) || !validModelId(rule.target)) return 'compact_model_invalid'
  if (modelKey(rule.source) === modelKey(rule.target)) return 'compact_same_model'
  return null
}

export function validateCompactConfig(config: CompactConfig, maxRules = 200): CompactErrorCode | null {
  if ((config.rules || []).length > maxRules) return 'compact_too_many'
  const seen = new Set<string>()
  for (const rule of config.rules || []) {
    const error = compactRuleError(rule)
    if (error) return error
    const key = `${rule.client}\u0000${modelKey(rule.source)}`
    if (seen.has(key)) return 'compact_duplicate_source'
    seen.add(key)
  }
  return null
}

export function compactModelOptions(
  models: RouteModelOption[],
  exclude?: string,
  current?: string,
): string[] {
  const excludeKey = exclude ? modelKey(exclude) : ''
  const currentKey = current ? modelKey(current) : ''
  return dedupeModelIds(models).filter(id => {
    const key = modelKey(id)
    return key !== excludeKey || key === currentKey
  })
}

export function compactModelLabel(models: RouteModelOption[], id: string): string {
  const item = models.find(model => modelKey(model.id) === modelKey(id))
  if (!item) return id
  const detail = [item.providerLabel || item.provider, item.name && item.name !== item.id ? item.name : '']
    .filter(Boolean)
    .join(' · ')
  return detail ? `${item.id}（${detail}）` : item.id
}

/* ─── 标题生成路由 ───────────────────────────────────────── */

export type TitleErrorCode =
  | 'title_too_many'
  | 'title_rule_clients_too_many'
  | 'title_rule_client_invalid'
  | 'title_rule_client_duplicate'
  | 'title_rule_clients_required'
  | 'title_rule_model_required'
  | 'title_rule_model_invalid'

export const TITLE_MAX_RULES = 32
export const TITLE_MAX_CLIENTS = 32

export function newTitleRule(): TitleRule {
  return { enabled: true, clients: [], model: '', fallback: 'original' }
}

export function toggleTitleClient(rule: TitleRule, clientId: string): TitleRule {
  const clients = rule.clients.includes(clientId)
    ? rule.clients.filter(id => id !== clientId)
    : [...rule.clients, clientId]
  return { ...rule, clients }
}

export function validateTitleConfig(config: TitleConfig, knownClients: string[]): TitleErrorCode | null {
  if ((config.rules || []).length > TITLE_MAX_RULES) return 'title_too_many'
  const known = new Set(knownClients)
  for (const rule of config.rules || []) {
    if ((rule.clients || []).length > TITLE_MAX_CLIENTS) return 'title_rule_clients_too_many'
    const seen = new Set<string>()
    for (const client of rule.clients || []) {
      if (!known.has(client)) return 'title_rule_client_invalid'
      if (seen.has(client)) return 'title_rule_client_duplicate'
      seen.add(client)
    }
    const live = Boolean(config.enabled && rule.enabled)
    if (live && !rule.clients.length) return 'title_rule_clients_required'
    const model = rule.model || ''
    if (!model.trim()) {
      if (live) return 'title_rule_model_required'
      continue
    }
    if (!validModelId(model)) return 'title_rule_model_invalid'
  }
  return null
}

export function titleClientLabel(
  clients: Array<{ id: string; label: string }>,
  id: string,
): string {
  return clients.find(client => client.id === id)?.label || id
}

export function titleModelIds(models: RouteModelOption[]): string[] {
  return dedupeModelIds(models)
}

/* ─── 图片兼容配置 ───────────────────────────────────────── */

export type VisionErrorCode =
  | 'vision_timeout_range'
  | 'vision_model_invalid'
  | 'vision_model_duplicate'
  | 'vision_target_invalid'
  | 'vision_target_duplicate'
  | 'vision_too_many_targets'
  | 'vision_assist_target_required'
  | 'vision_shared_missing'
  | 'vision_reroute_route_required'
  | 'vision_reroute_target_required'
  | 'vision_too_many_models'

function validTarget(target: VisionTarget | null | undefined): boolean {
  if (!target) return false
  return validModelId(target.provider) && validModelId(target.model)
    && (!target.reasoning || !CONTROL_CHARS.test(target.reasoning))
}

export function visionModelRefKey(ref: VisionModelRef): string {
  return JSON.stringify([ref.provider, ref.model.trim().toLowerCase()])
}

export function visionTargetKey(target: VisionTarget | null | undefined): string {
  return target ? JSON.stringify([target.provider, target.model.trim().toLowerCase()]) : ''
}

export function parseVisionTargetKey(key: string): VisionModelRef | null {
  try {
    const parsed: unknown = JSON.parse(key)
    if (!Array.isArray(parsed) || parsed.length !== 2) return null
    const [provider, model] = parsed
    if (typeof provider !== 'string' || typeof model !== 'string' || !provider || !model) return null
    return { provider, model }
  } catch {
    return null
  }
}

export function visionTargetCandidates(models: VisionModelChoice[]): VisionModelChoice[] {
  const seen = new Set<string>()
  const result: VisionModelChoice[] = []
  for (const model of models || []) {
    if (!model?.provider || !model?.model) continue
    if (model.capabilities?.supportsImages !== true) continue
    const key = visionModelRefKey({ provider: model.provider, model: model.model })
    if (seen.has(key)) continue
    seen.add(key)
    result.push(model)
  }
  return result
}

export function visionModelLabel(
  models: VisionModelChoice[],
  ref: { provider: string; model: string } | null | undefined,
): string {
  if (!ref) return ''
  const found = (models || []).find(model =>
    model.provider === ref.provider && modelKey(model.model) === modelKey(ref.model))
  if (!found) return `${ref.provider} · ${ref.model}`
  return `${found.providerLabel || found.provider} · ${found.model}`
}

export function visionTargetFromModel(model: VisionModelChoice): VisionTarget {
  return { provider: model.provider, model: model.model, reasoning: '' }
}

export function parseVisionTargetKeyToTarget(key: string, reasoning = ''): VisionTarget | null {
  const ref = parseVisionTargetKey(key)
  return ref ? { provider: ref.provider, model: ref.model, reasoning } : null
}

function normalizeTarget(target: VisionTarget | null | undefined): VisionTarget | null {
  if (!target) return null
  if (!target.provider || !target.model) return null
  return { provider: target.provider, model: target.model, reasoning: target.reasoning || '' }
}

function validateModelRefs(refs: VisionModelRef[]): VisionErrorCode | null {
  const seen = new Set<string>()
  for (const ref of refs || []) {
    if (!ref || !validModelId(ref.provider) || !validModelId(ref.model)) return 'vision_model_invalid'
    const key = visionModelRefKey(ref)
    if (seen.has(key)) return 'vision_model_duplicate'
    seen.add(key)
  }
  return null
}

function validateTargets(targets: VisionTarget[], maxTargets: number): VisionErrorCode | null {
  if (targets.length > maxTargets) return 'vision_too_many_targets'
  const seen = new Set<string>()
  for (const target of targets) {
    if (!validTarget(target)) return 'vision_target_invalid'
    const key = visionTargetKey(target)
    if (seen.has(key)) return 'vision_target_duplicate'
    seen.add(key)
  }
  return null
}

export function validateVisionConfig(
  config: VisionConfig,
  options: { sharedTarget?: VisionTarget | null; maxTargets?: number; maxModels?: number } = {},
): VisionErrorCode | null {
  const timeout = Number(config.timeoutSeconds)
  if (!Number.isInteger(timeout) || timeout < 5 || timeout > 120) return 'vision_timeout_range'
  const maxTargets = options.maxTargets ?? 8
  const maxModels = options.maxModels ?? 2000
  if ((config.assist?.models || []).length > maxModels || (config.reroute?.models || []).length > maxModels) {
    return 'vision_too_many_models'
  }
  const assistModelError = validateModelRefs(config.assist?.models || [])
  if (assistModelError) return assistModelError
  const rerouteModelError = validateModelRefs(config.reroute?.models || [])
  if (rerouteModelError) return rerouteModelError
  const targetsError = validateTargets(config.reroute?.targets || [], maxTargets)
  if (targetsError) return targetsError
  if (config.assist?.target && !validTarget(config.assist.target)) {
    return 'vision_target_invalid'
  }
  if (!config.enabled) return null
  if ((config.assist?.models || []).length > 0) {
    if (config.assist.source === 'custom' && !config.assist.target) return 'vision_assist_target_required'
    if (config.assist.source === 'shared' && !options.sharedTarget) return 'vision_shared_missing'
  }
  if ((config.reroute?.models || []).length > 0) {
    const designated = config.reroute.fallback === 'designated' && config.reroute.targets.length > 0
    if (!config.reroute.preferCurrentRoute && !designated) return 'vision_reroute_route_required'
    if (config.reroute.fallback === 'designated' && !config.reroute.targets.length) {
      return 'vision_reroute_target_required'
    }
  }
  return null
}

export function normalizeVisionModelRefs(refs: VisionModelRef[]): VisionModelRef[] {
  const seen = new Set<string>()
  const result: VisionModelRef[] = []
  for (const ref of refs || []) {
    if (!ref || !ref.provider || !ref.model) continue
    const key = visionModelRefKey(ref)
    if (seen.has(key)) continue
    seen.add(key)
    result.push({ provider: ref.provider, model: ref.model })
  }
  return result
}

export function normalizeVisionTargets(targets: VisionTarget[]): VisionTarget[] {
  const seen = new Set<string>()
  const result: VisionTarget[] = []
  for (const target of targets || []) {
    const clean = normalizeTarget(target)
    if (!clean) continue
    const key = visionTargetKey(clean)
    if (seen.has(key)) continue
    seen.add(key)
    result.push(clean)
  }
  return result
}

/**
 * 组装 PUT /api/vision-compatibility 的 config。
 *
 * 手机端沿用两块设置（assist / reroute）读写：不带 `rules`（服务端收到空规则时
 * 会把两块折叠成规则），也不带 `sharedTarget` / 旧版 `mode` / `overrides`。
 */
export function buildVisionSaveConfig(config: VisionConfig): Record<string, unknown> {
  const assistTarget = normalizeTarget(config.assist?.target)
  return {
    enabled: Boolean(config.enabled),
    assist: {
      models: normalizeVisionModelRefs(config.assist?.models || []),
      source: config.assist?.source === 'custom' ? 'custom' : 'shared',
      target: assistTarget,
      reuseResults: Boolean(config.assist?.reuseResults),
    },
    reroute: {
      models: normalizeVisionModelRefs(config.reroute?.models || []),
      preferCurrentRoute: Boolean(config.reroute?.preferCurrentRoute),
      fallback: config.reroute?.fallback === 'designated' ? 'designated' : 'stop',
      targets: normalizeVisionTargets(config.reroute?.targets || []),
    },
    unknownCapability: config.unknownCapability === 'compat' ? 'compat' : 'try_original',
    timeoutSeconds: Math.trunc(Number(config.timeoutSeconds) || 30),
  }
}

export function visionConfigFromView(view: VisionView): VisionConfig {
  return structuredClone(view.config)
}

export function addVisionTarget(targets: VisionTarget[], target: VisionTarget, maxTargets = 8): VisionTarget[] {
  const key = visionTargetKey(target)
  if (!key || targets.some(item => visionTargetKey(item) === key) || targets.length >= maxTargets) return targets
  return [...targets, { provider: target.provider, model: target.model, reasoning: target.reasoning || '' }]
}

export function removeVisionTarget(targets: VisionTarget[], index: number): VisionTarget[] {
  return targets.filter((_, at) => at !== index)
}

export function moveVisionTarget(targets: VisionTarget[], index: number, direction: -1 | 1): VisionTarget[] {
  const to = index + direction
  if (index < 0 || to < 0 || to >= targets.length) return targets
  const next = [...targets]
  ;[next[index], next[to]] = [next[to], next[index]]
  return next
}

export function toggleVisionModelRef(refs: VisionModelRef[], ref: VisionModelRef): VisionModelRef[] {
  const key = visionModelRefKey(ref)
  return refs.some(item => visionModelRefKey(item) === key)
    ? refs.filter(item => visionModelRefKey(item) !== key)
    : [...refs, { provider: ref.provider, model: ref.model }]
}

export function visionConfigDirty(draft: VisionConfig | null, baseline: VisionConfig | null): boolean {
  return isDirtyJson(draft, baseline)
}
