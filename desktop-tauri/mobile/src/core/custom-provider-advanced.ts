/**
 * 自定义提供商高级配置纯逻辑（N-08）：
 *   · Base URL 完整请求地址预览（与桌面 `models-custom-source.ts` 同口径）；
 *   · 识别误贴进 Base URL 末尾的具体接口路径并提供「去除末尾路径」；
 *   · 新建自定义提供商时 User-Agent 是否可覆盖（与桌面 `customUserAgentEditable` 同口径）。
 */

export function normalizeCustomProtocol(value: unknown): string {
  const text = String(value ?? '').trim()
  const allowed = [
    'chat_completions',
    'responses',
    'anthropic',
    'gemini',
    'images',
    'embeddings',
    'rerank',
    'decisions',
    'systemone',
  ]
  return allowed.includes(text) ? text : 'chat_completions'
}

export function geminiVersionedBase(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '').replace(/\/models$/i, '')
  if (!trimmed) return ''
  return /\/(?:v1beta|v1alpha|v1)$/i.test(trimmed) ? trimmed : `${trimmed}/v1beta`
}

export function previewCustomEndpointUrl(baseUrl: unknown, protocol: unknown, urlSuffix: unknown = ''): string {
  const base = String(baseUrl ?? '').trim().replace(/\/+$/, '')
  if (!base) return ''
  const proto = normalizeCustomProtocol(protocol)
  const suffix = String(urlSuffix ?? '').trim()
  if (proto === 'anthropic') {
    const path = base.toLowerCase().endsWith('/v1') ? '/messages' : '/v1/messages'
    return `${base}${path}${suffix}`
  }
  if (proto === 'gemini') {
    const versioned = geminiVersionedBase(base)
    return versioned ? `${versioned}/models/{model}:generateContent${suffix}` : ''
  }
  if (proto === 'responses') return `${base}/responses${suffix}`
  if (proto === 'images') {
    const cleanBase = base.replace(/\/images\/(?:generations|edits)$/i, '')
    return `${cleanBase}/images/generations${suffix}`
  }
  if (proto === 'embeddings') return `${base}/embeddings${suffix}`
  if (proto === 'rerank') return `${base}/rerank${suffix}`
  if (proto === 'decisions') {
    return base.toLowerCase().endsWith('/decisions') ? `${base}${suffix}` : `${base}/decisions${suffix}`
  }
  if (proto === 'systemone') {
    const lower = base.toLowerCase()
    if (lower.endsWith('/systemone')) return `${base}${suffix}`
    if (/^https?:\/\/(?:[^/]+\.)?opencode\.ai\/(?:inference\/v1|zen\/go\/v1)$/i.test(base)) {
      const origin = base.replace(/\/(?:inference\/v1|zen\/go\/v1)$/i, '')
      return `${origin}/inference/systemone/v1/systemone${suffix}`
    }
    if (/^https?:\/\/(?:[^/]+\.)?volces\.com\/api\/(?:coding\/)?v3$/i.test(base)) {
      return `${base.replace(/\/api\/(?:coding\/)?v3$/i, '/api/v1/systemone')}${suffix}`
    }
    return `${base}/systemone${suffix}`
  }
  return `${base}/chat/completions${suffix}`
}

/** 识别用户把完整接口路径误贴进 Base URL 末尾，返回清理后的前缀；未命中返回 null。 */
export function detectTrailingEndpoint(baseUrl: string, protocol: string): string | null {
  const trimmed = baseUrl.trim().replace(/\/+$/, '')
  if (!trimmed) return null
  const proto = normalizeCustomProtocol(protocol)
  if (proto === 'anthropic') {
    if (/\/v1\/messages$/i.test(trimmed)) return trimmed.replace(/\/v1\/messages$/i, '')
    if (/\/messages$/i.test(trimmed)) return trimmed.replace(/\/messages$/i, '')
    return null
  }
  if (proto === 'gemini') {
    const versionedModels = /\/(?:v1beta|v1alpha|v1)\/models(?:[/:].*)?(?:\?.*)?$/i
    if (versionedModels.test(trimmed)) return trimmed.replace(versionedModels, '')
    const bareModels = /\/models(?:[/:].*)?(?:\?.*)?$/i
    if (bareModels.test(trimmed)) return trimmed.replace(bareModels, '')
    if (/:(?:stream)?generateContent(?:\?.*)?$/i.test(trimmed)) {
      return trimmed.replace(/\/[^/]*:(?:stream)?generateContent(?:\?.*)?$/i, '')
    }
    return null
  }
  if (
    /\/(?:chat\/completions|responses|messages|images\/generations|images\/edits|embeddings|rerank|decisions|systemone)$/i.test(trimmed)
  ) {
    return trimmed.replace(
      /\/(?:chat\/completions|responses|messages|images\/generations|images\/edits|embeddings|rerank|decisions|systemone)$/i,
      '',
    )
  }
  return null
}

/** 新家创建后写入初始模型清单（含别名映射）时，过滤空值 / 同名字段（桌面 saveModels 同口径）。 */
export function buildImportedProviderModels(item: {
  models?: unknown[]
  modelMappings?: Array<{ alias?: string; target?: string }>
}): {
  models: Array<{ id: string; enabled: boolean; reasoning: string }>
  mappings: Array<{ alias: string; target: string; enabled: boolean; reasoning: string }>
} {
  const models = (Array.isArray(item.models) ? item.models : [])
    .map(entry => String(entry || '').trim())
    .filter(Boolean)
    .map(id => ({ id, enabled: true, reasoning: '' }))
  const mappings = (Array.isArray(item.modelMappings) ? item.modelMappings : [])
    .map(pair => ({
      alias: String(pair?.alias || '').trim(),
      target: String(pair?.target || '').trim(),
    }))
    .filter(pair => pair.alias && pair.target && pair.alias.toLowerCase() !== pair.target.toLowerCase())
    .map(pair => ({ ...pair, enabled: true, reasoning: '' }))
  return { models, mappings }
}
