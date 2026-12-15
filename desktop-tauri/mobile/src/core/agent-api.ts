// 手机端「Agent 配置」HTTP 封装（G-02，仅服务器侧 /api/agents*）。
//
// 桌面端走 workbuddyDesktop 桥（本机 / 远端双 scope）；手机端只有网关服务器侧，
// 直接调同一组 HTTP 接口。请求体由 agent-config.ts 的纯函数构造，这里只负责发送。

import { apiCall } from './client'
import {
  resourceBasePath,
  type AgentPayload,
  type AgentPreview,
  type CatalogModel,
  type LocalDirectStatus,
  type McpResource,
  type PromptResource,
  type ResourceKind,
  type ResourcePreview,
  type SkillsResource,
} from './agent-config'

export function fetchAgents(refresh = false, signal?: AbortSignal): Promise<AgentPayload> {
  return apiCall<AgentPayload>(`/api/agents${refresh ? '?refresh=1' : ''}`, { signal })
}

export async function fetchAgentModels(gatewayKeyId?: string, signal?: AbortSignal): Promise<CatalogModel[]> {
  const query = gatewayKeyId ? `?gatewayKeyId=${encodeURIComponent(gatewayKeyId)}` : ''
  const result = await apiCall<{ models?: unknown }>(`/api/agents/models${query}`, { signal })
  return Array.isArray(result?.models) ? (result.models as CatalogModel[]) : []
}

export function saveAgentConfig(payload: Record<string, unknown>): Promise<AgentPayload> {
  return apiCall<AgentPayload>('/api/agents/profiles', { method: 'POST', body: payload })
}

export function previewAgentConfig(payload: Record<string, unknown>): Promise<AgentPreview> {
  return apiCall<AgentPreview>('/api/agents/preview', { method: 'POST', body: payload })
}

export function applyAgentConfig(payload: Record<string, unknown>): Promise<AgentPayload> {
  return apiCall<AgentPayload>('/api/agents/apply', { method: 'POST', body: payload })
}

export function restoreAgentConfig(payload: Record<string, unknown>): Promise<AgentPayload> {
  return apiCall<AgentPayload>('/api/agents/restore', { method: 'POST', body: payload })
}

export function importAgentClient(payload: Record<string, unknown>): Promise<AgentPayload> {
  return apiCall<AgentPayload>('/api/agents/import', { method: 'POST', body: payload })
}

export function fetchAgentResource<T = PromptResource | SkillsResource | McpResource>(
  clientId: string,
  kind: ResourceKind,
  signal?: AbortSignal,
): Promise<T> {
  return apiCall<T>(`${resourceBasePath(clientId)}?kind=${kind}`, { signal })
}

export function fetchAgentSkill(clientId: string, skillId: string, signal?: AbortSignal): Promise<PromptResource> {
  return apiCall<PromptResource>(`${resourceBasePath(clientId)}?kind=skill&id=${encodeURIComponent(skillId)}`, { signal })
}

export function previewAgentResource(clientId: string, payload: Record<string, unknown>): Promise<ResourcePreview> {
  return apiCall<ResourcePreview>(`${resourceBasePath(clientId)}/preview`, { method: 'POST', body: payload })
}

export function applyAgentResource(clientId: string, payload: Record<string, unknown>): Promise<unknown> {
  return apiCall<unknown>(`${resourceBasePath(clientId)}/apply`, { method: 'POST', body: payload })
}

export function fetchLocalDirectStatus(signal?: AbortSignal): Promise<LocalDirectStatus> {
  return apiCall<LocalDirectStatus>('/api/agents/local-direct', { signal })
}

export function saveLocalDirectSettings(payload: Record<string, unknown>): Promise<LocalDirectStatus> {
  return apiCall<LocalDirectStatus>('/api/agents/local-direct', { method: 'PUT', body: payload })
}

export function syncLocalDirect(forceRescan = false, agentId?: string): Promise<{ report?: { inserted?: number; dedupedGateway?: number }; status?: LocalDirectStatus } & Record<string, unknown>> {
  return apiCall('/api/agents/local-direct/sync', { method: 'POST', body: { forceRescan, ...(agentId ? { agentId } : {}) } })
}
