import { apiCall, authHeaders, resolveUrl } from './client'
import type {
  ApiKeyOption,
  CustomMcpDetail,
  CustomMcpSavePayload,
  CustomSkillDetail,
  CustomSkillInspectResult,
  CustomSkillUpdatePayload,
  CustomSkillUploadPayload,
  ImageConfigView,
  ImageGenerationConfig,
  ImageJob,
  ImageJobStorage,
  InstallInfo,
  InstallOutcome,
  InstallTarget,
  ModelsManageView,
  ProviderKeyUpdate,
  ProviderSelection,
  ProviderTestResult,
  SearchProviderRow,
  ToolProtocol,
  ToolService,
  VisionConfig,
  VisionKeyOption,
} from './tools-data'

/**
 * 手机端「MCP & Skills」的 HTTP 封装。
 *
 * 只走服务器侧 `/api/tools/*`；桌面本机专属的 `/api/client-tools/*`（安装到当前电脑）
 * 在手机端没有对应对象，不接。所有管理请求都经 `apiCall`（同一套鉴权 / 错误信封 /
 * 401·403 引导登录口径）。
 */

const TOOLS = '/api/tools'

/* ─── 服务列表 / 开关 / 超时 ──────────────────────────────── */

export const fetchToolServices = (protocol?: ToolProtocol): Promise<ToolService[]> =>
  apiCall<ToolService[]>(`${TOOLS}/servers${protocol ? `?protocol=${protocol}` : ''}`)

export const patchToolServer = (id: string, body: Record<string, unknown>): Promise<ToolService> =>
  apiCall<ToolService>(`${TOOLS}/servers/${encodeURIComponent(id)}`, { method: 'PATCH', body })

/* ─── 上游搜索提供商 ─────────────────────────────────────── */

export const fetchToolProviders = (): Promise<SearchProviderRow[]> => apiCall<SearchProviderRow[]>(`${TOOLS}/providers`)

export const fetchProviderSelection = (): Promise<ProviderSelection> =>
  apiCall<ProviderSelection>(`${TOOLS}/provider-selection`)

export const saveProviderSelection = (value: ProviderSelection): Promise<ProviderSelection> =>
  apiCall<ProviderSelection>(`${TOOLS}/provider-selection`, { method: 'PUT', body: value })

export const saveToolProvider = (
  provider: string,
  body: { api_key?: string; keys?: ProviderKeyUpdate[]; account_id?: string | null; enabled?: boolean; max_results?: number | null },
): Promise<SearchProviderRow> =>
  apiCall<SearchProviderRow>(`${TOOLS}/providers/${encodeURIComponent(provider)}`, { method: 'PUT', body })

export const clearToolProviderKey = (provider: string): Promise<{ success: boolean }> =>
  apiCall<{ success: boolean }>(`${TOOLS}/providers/${encodeURIComponent(provider)}/key`, { method: 'DELETE' })

export const testToolProvider = (
  provider: string,
  keyId?: string,
  operation: 'search' | 'fetch' = 'search',
): Promise<ProviderTestResult> => {
  const query = new URLSearchParams({ operation })
  if (keyId) query.set('key_id', keyId)
  return apiCall<ProviderTestResult>(`${TOOLS}/providers/${encodeURIComponent(provider)}/test?${query.toString()}`, {
    method: 'POST',
    body: {},
  })
}

/* ─── 视觉分析配置 ───────────────────────────────────────── */

export const fetchVisionConfig = (): Promise<{ config: VisionConfig | null; keys: VisionKeyOption[] }> =>
  apiCall(`${TOOLS}/vision/config`)

export const saveVisionConfig = (body: Record<string, unknown>): Promise<VisionConfig> =>
  apiCall<VisionConfig>(`${TOOLS}/vision/config`, { method: 'PUT', body })

export const clearVisionConfig = (): Promise<{ success: boolean }> =>
  apiCall<{ success: boolean }>(`${TOOLS}/vision/config`, { method: 'DELETE' })

export const testVisionConfig = (): Promise<{ success: boolean; duration_ms?: number; reply?: string; error?: string }> =>
  apiCall(`${TOOLS}/vision/config/test`, { method: 'POST', body: {} })

export const fetchModelsManage = (): Promise<ModelsManageView> => apiCall<ModelsManageView>('/api/models/manage')

/* ─── 图片生成配置与任务 ─────────────────────────────────── */

export const fetchImageConfig = (): Promise<ImageConfigView> =>
  apiCall<ImageConfigView>(`${TOOLS}/image-generation/config`)

export const saveImageConfig = (config: ImageGenerationConfig): Promise<ImageConfigView> =>
  apiCall<ImageConfigView>(`${TOOLS}/image-generation/config`, { method: 'PUT', body: config })

export const clearImageConfig = (): Promise<{ success: boolean }> =>
  apiCall<{ success: boolean }>(`${TOOLS}/image-generation/config`, { method: 'DELETE' })

export const fetchImageJobs = (): Promise<{ jobs: ImageJob[]; storage?: ImageJobStorage }> =>
  apiCall(`${TOOLS}/image-generation/jobs`)

export const deleteImageJob = (id: string): Promise<{ success: boolean }> =>
  apiCall<{ success: boolean }>(`${TOOLS}/image-generation/jobs/${encodeURIComponent(id)}`, { method: 'DELETE' })

export async function downloadImageFile(id: string): Promise<Blob> {
  const response = await fetch(resolveUrl(`${TOOLS}/image-generation/files/${encodeURIComponent(id)}`), {
    method: 'GET',
    headers: authHeaders(),
  })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return response.blob()
}

/* ─── 自定义 MCP ─────────────────────────────────────────── */

export const createCustomMcp = (body: CustomMcpSavePayload): Promise<{ service: ToolService; mcp: CustomMcpDetail }> =>
  apiCall(`${TOOLS}/custom-mcps`, { method: 'POST', body })

export const fetchCustomMcp = (id: string): Promise<{ service: ToolService; mcp: CustomMcpDetail }> =>
  apiCall(`${TOOLS}/custom-mcps/${encodeURIComponent(id)}`)

export const updateCustomMcp = (
  id: string,
  body: CustomMcpSavePayload,
): Promise<{ service: ToolService; mcp: CustomMcpDetail }> =>
  apiCall(`${TOOLS}/custom-mcps/${encodeURIComponent(id)}`, { method: 'PUT', body })

export const deleteCustomMcp = (
  id: string,
  uninstallClients = false,
): Promise<{ success: boolean; uninstall_results?: InstallOutcome[] }> =>
  apiCall(`${TOOLS}/custom-mcps/${encodeURIComponent(id)}${uninstallClients ? '?uninstall_clients=1' : ''}`, {
    method: 'DELETE',
  })

/* ─── 自定义 Skill ───────────────────────────────────────── */

export const inspectCustomSkill = (body: {
  filename: string
  format: 'zip' | 'markdown'
  content_base64?: string
  content_text?: string
}): Promise<CustomSkillInspectResult> =>
  apiCall(`${TOOLS}/custom-skills/inspect`, { method: 'POST', body })

export const createCustomSkill = (
  body: CustomSkillUploadPayload,
): Promise<{ service: ToolService; skill: CustomSkillDetail }> =>
  apiCall(`${TOOLS}/custom-skills`, { method: 'POST', body })

export const updateCustomSkill = (
  id: string,
  body: CustomSkillUpdatePayload,
): Promise<{ service: ToolService; skill: CustomSkillDetail }> =>
  apiCall(`${TOOLS}/custom-skills/${encodeURIComponent(id)}`, { method: 'PUT', body })

export const deleteCustomSkill = (
  id: string,
  uninstallClients = false,
): Promise<{ success: boolean; uninstall_results?: InstallOutcome[] }> =>
  apiCall(`${TOOLS}/custom-skills/${encodeURIComponent(id)}${uninstallClients ? '?uninstall_clients=1' : ''}`, {
    method: 'DELETE',
  })

/* ─── 安装信息 / 服务器侧安装卸载 ────────────────────────── */

export const fetchInstallInfo = (service: string): Promise<InstallInfo> =>
  apiCall(`${TOOLS}/install-info?service=${encodeURIComponent(service)}`)

export const fetchInstallTargets = (
  service: string,
  protocol: 'skill' | 'mcp',
  options?: { packageName?: string; transport?: string },
): Promise<{ targets: InstallTarget[] }> => {
  const params = new URLSearchParams({ service, protocol })
  if (options?.packageName) params.set('package_name', options.packageName)
  if (options?.transport) params.set('transport', options.transport)
  return apiCall(`${TOOLS}/install-targets?${params.toString()}`)
}

export const fetchToolApiKeys = (): Promise<{ keys: ApiKeyOption[] }> =>
  apiCall(`${TOOLS}/api-keys`)

export const installSkillOnServer = (body: {
  service_id?: string
  variant?: string
  api_key_id?: string
  clients: string[]
}): Promise<{ results: InstallOutcome[] }> =>
  apiCall(`${TOOLS}/install-skill`, { method: 'POST', body })

export const installMcpOnServer = (body: {
  service_id: string
  mode?: string
  api_key_id?: string
  clients: string[]
  output_directory?: string
  reference_directories?: string[]
}): Promise<{ results: InstallOutcome[] }> =>
  apiCall(`${TOOLS}/install-mcp`, { method: 'POST', body })

export const uninstallSkillOnServer = (body: {
  service_id: string
  package_name?: string
  clients: string[]
}): Promise<{ results: InstallOutcome[] }> =>
  apiCall(`${TOOLS}/uninstall-skill`, { method: 'POST', body })

export const uninstallMcpOnServer = (body: {
  service_id: string
  package_name?: string
  clients: string[]
}): Promise<{ results: InstallOutcome[] }> =>
  apiCall(`${TOOLS}/uninstall-mcp`, { method: 'POST', body })
