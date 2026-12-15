import { apiCall } from './client'
import type { ManageView } from './api'

/* 模型管理增强（N-09 / N-10 / N-11）新增的端点封装。
 * 既有 `/api/models/*` 与 `/api/custom-providers/*` 的封装在 api.ts 里；
 * 这里只补手机端此前没接的几条，避免把 api.ts 撑大。 */

export type CustomProviderFetchModelsResponse = { models?: string[] }

export function fetchCustomProviderModels(
  providerId: string,
  signal?: AbortSignal,
): Promise<CustomProviderFetchModelsResponse> {
  return apiCall<CustomProviderFetchModelsResponse>('/api/custom-providers/fetch-models', {
    method: 'POST',
    body: { providerId },
    signal,
  })
}

export type RemoveCustomProviderResponse = {
  removed?: number
  accountsRemoved?: number
  keysUpdated?: number
  keysUnrestricted?: number
  list?: unknown
}

export function removeCustomProvider(providerId: string): Promise<RemoveCustomProviderResponse> {
  return apiCall<RemoveCustomProviderResponse>('/api/custom-providers/remove', {
    method: 'POST',
    body: { id: providerId },
  })
}

export function addCustomModel(payload: { provider: string; id: string }): Promise<ManageView> {
  return apiCall<ManageView>('/api/models/custom', { method: 'POST', body: payload })
}

export function removeCustomModel(payload: { provider: string; id: string }): Promise<ManageView> {
  return apiCall<ManageView>('/api/models/custom/remove', { method: 'POST', body: payload })
}

export function setModelCapabilities(payload: {
  provider: string
  id: string
  capabilities: Record<string, number | boolean | string[] | null>
}): Promise<ManageView> {
  return apiCall<ManageView>('/api/models/capabilities', { method: 'POST', body: payload })
}

export type ModelAccessKeyChoice = {
  id?: string
  name?: string
  key?: string
  masked?: string
  enabled?: boolean
  role?: string
  source?: string
  expired?: boolean
  allowedProviders?: string[]
  allowedModels?: string[]
  usageLimit?: unknown
  maxConcurrent?: number | null
}

export function fetchModelAccessKeys(
  signal?: AbortSignal,
): Promise<{ keys?: ModelAccessKeyChoice[] }> {
  return apiCall<{ keys?: ModelAccessKeyChoice[] }>('/api/model-access/keys', { signal })
}
