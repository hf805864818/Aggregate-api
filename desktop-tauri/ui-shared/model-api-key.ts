import type { ClientEvidence } from './client-identification'

export type ModelApiKey = {
  id: string
  name: string
  key: string
  masked: string
  source: 'key' | 'env'
  /**
   * 网关 Key 的显式角色（`role=user` 只能调模型，`role=admin` 管理面全通）。
   *
   * 后端 `public_json` 一直带着这个字段，前端此前没读 —— 于是「哪些 Key 能
   * 发起模型测试」在界面上完全看不出来，默认挑中的又往往是新建的
   * `role=user` Key，撞上 `/api/models/test` 的 admin-only 闸门直接 403。
   * 缺失时保持 `undefined`：环境变量 Key 没有 role 字段（`scope=None`，
   * `effective_role` 判成 admin），按「能测」处理由调用方决定，不在这里猜。
   */
  role?: 'user' | 'admin'
  allowedProviders: string[]
  allowedModels: string[]
}

export function parseModelApiKeys(raw: unknown): ModelApiKey[] {
  const payload = raw && typeof raw === 'object' ? raw as { keys?: unknown } : {}
  if (!Array.isArray(payload.keys)) throw new Error('API Key 列表响应不完整')
  return payload.keys.flatMap(value => {
    if (!value || typeof value !== 'object') return []
    const entry = value as Record<string, unknown>
    if (entry.enabled === false || typeof entry.id !== 'string' || !entry.id
      || typeof entry.key !== 'string' || !entry.key) return []
    const strings = (items: unknown) => Array.isArray(items)
      ? items.filter((item): item is string => typeof item === 'string') : []
    // 只认两个合法值（与后端 `KeyRole::as_str` 同一口径）；其它形态不猜，
    // 留空让调用方按「读不出角色」处理。
    const role = entry.role === 'admin' ? 'admin' as const
      : entry.role === 'user' ? 'user' as const : undefined
    return [{
      id: entry.id,
      name: typeof entry.name === 'string' ? entry.name : '',
      key: entry.key,
      masked: typeof entry.masked === 'string' ? entry.masked : '',
      source: entry.source === 'env' ? 'env' as const : 'key' as const,
      role,
      allowedProviders: strings(entry.allowedProviders),
      allowedModels: strings(entry.allowedModels),
    }]
  })
}

/**
 * 这把 Key 能不能发起模型测试（`/api/models/test` 是 admin-only 管理面操作）。
 *
 * 环境变量 Key 一定可以：它走 `scope = None` 分支，`effective_role` 判成
 * admin。其余 Key 只看 `role === 'admin'` —— 读不出角色（`undefined`）的
 * 一律按不能测处理，与后端 `KeyRole::from_stored` 的 fail-closed 同向。
 */
export function modelApiKeyCanTest(key: ModelApiKey): boolean {
  return key.source === 'env' || key.role === 'admin'
}

export function modelApiKeyLabel(key: ModelApiKey): string {
  return [key.name || key.id, key.masked].filter(Boolean).join(' · ')
}

export function modelApiKeyAllows(key: ModelApiKey, model: string, provider?: string): boolean {
  const includes = (values: string[], value: string) => !values.length
    || values.some(item => item.trim().toLowerCase() === value.trim().toLowerCase())
  return includes(key.allowedModels, model) && (!provider || includes(key.allowedProviders, provider))
}

export type RequestIdentity = {
  client?: string
  clientLabel?: string
  clientEvidence?: ClientEvidence
  isTest?: boolean
  apiKeyId?: string
  apiKeyName?: string
  apiKeySource?: string
}

type Translate = (text: string) => string

export function requestClientLabel(entry: RequestIdentity, t: Translate): string {
  if (entry.clientEvidence?.method === 'missing') return t('未提供客户端标识')
  if (entry.client === 'other' && entry.clientEvidence?.candidate) return `${entry.clientEvidence.candidate} · ${t('待确认')}`
  switch (entry.client) {
    case 'model_test': return t('模型测试')
    case 'assistant': return t('模型对话')
    case 'assistant_images': return t('助手图片工具')
    case 'assistant_title': return t('助手标题总结')
    case 'image-generation': return `${t('图片生成')} MCP`
    case 'checkin_keepalive': return t('日活保活')
    case 'other': return entry.clientEvidence ? t('未知客户端') : t('其它')
    default: return entry.clientLabel || entry.clientEvidence?.clientName || entry.client || (entry.isTest ? t('模型测试') : t('未记录客户端'))
  }
}

export function requestApiKeyLabel(entry: RequestIdentity, t: Translate): string {
  if (entry.apiKeySource === 'key') return entry.apiKeyName || entry.apiKeyId || t('未命名')
  if (entry.apiKeySource === 'env') return t('环境变量 Key')
  if (entry.apiKeySource === 'none') return t('免鉴权调用')
  if (entry.apiKeySource === 'local_direct') return t('本机直连')
  if (entry.isTest) return requestClientLabel(entry, t)
  return t('历史未记录 Key')
}
