import { t } from './i18n'

/**
 * 手机端「MCP & Skills」数据层（类型 + 纯逻辑）。
 *
 * 与桌面 `ui-islands/src/islands/tools-*.ts(x)` 共用同一套 `/api/tools/*` 口径，
 * 但不引入任何 DOM / React / client 依赖：解析、校验、表单转换都是纯函数，
 * 便于 `node --test` 直接跑（见 test/tools-data.test.mjs）。
 * 真正发 HTTP 的薄封装在 `tools-api.ts`。
 */

export type ToolProtocol = 'skill' | 'mcp' | 'api'
export type ToolTab = 'all' | 'skill' | 'mcp'
export type ToolInstallScope = 'server'
export type ToolServiceId = string
export type CustomMcpTransport = 'stdio' | 'http' | 'sse'
export type LongQueryPolicy = 'truncate' | 'skip' | 'error'
export type SkillVariant = 'node' | 'python'

export type SkillVariantInfo = {
  id: SkillVariant
  label: string
  runtime: string
  recommended: boolean
  version: string
  entrypoint: string
}

export type ToolService = {
  id: ToolServiceId
  protocol: ToolProtocol
  key: string
  enabled: boolean
  capability_count: number
  endpoint: string
  package_name: string
  version: string
  timeout_seconds: number
  standalone?: boolean
  requires_api_key?: boolean
  recommended_variant?: string
  variants?: SkillVariantInfo[]
  docs_url?: string
  files?: string[]
  custom?: boolean
  name?: string
  description?: string
  transport?: CustomMcpTransport
  file_count?: number
  total_bytes?: number
  source_kind?: 'zip' | 'markdown'
  package_missing?: boolean
  updated_at?: number
}

export type MaskedKeyValue = { key: string; masked_value: string }
export type KeyValueInput = { key: string; value?: string; keep?: boolean }
export type McpKvRow = { id: number; key: string; value: string; maskedValue?: string }

export type CustomMcpDetail = {
  id: string
  server_name: string
  name: string
  description: string
  transport: CustomMcpTransport
  url: string
  headers: MaskedKeyValue[]
  command: string
  args: string[]
  env: MaskedKeyValue[]
  cwd: string
  timeout_seconds: number
  enabled: boolean
  created_at: number
  updated_at: number
  snippet_config?: Record<string, unknown>
}

export type CustomMcpSavePayload = {
  server_name?: string
  name?: string
  description?: string
  transport: CustomMcpTransport
  url?: string
  headers?: KeyValueInput[]
  command?: string
  args?: string[]
  env?: KeyValueInput[]
  cwd?: string
  timeout_seconds?: number
  enabled?: boolean
}

export type CustomMcpFormState = {
  serverName: string
  displayName: string
  description: string
  transport: CustomMcpTransport
  url: string
  headers: McpKvRow[]
  command: string
  argsText: string
  envRows: McpKvRow[]
  cwd: string
  timeoutText: string
}

export type CustomSkillInspectResult = {
  format: 'zip' | 'markdown'
  suggested_slug: string
  name: string
  description: string
  version: string
  files: string[]
  total_bytes: number
  has_frontmatter: boolean
  skill_md_preview: string
}

export type CustomSkillDetail = {
  id: string
  slug: string
  name: string
  description: string
  version: string
  files: string[]
  total_bytes: number
  source_kind: 'zip' | 'markdown'
  package_missing: boolean
  enabled: boolean
  created_at: number
  updated_at: number
  skill_md?: string
}

export type SkillPackageFile = {
  format: 'zip' | 'markdown'
  filename: string
  size: number
  content_base64?: string
  content_text?: string
}

export type CustomSkillUploadPayload = {
  slug: string
  name?: string
  description?: string
  version?: string
  format: 'zip' | 'markdown'
  filename: string
  content_base64?: string
  content_text?: string
}

export type CustomSkillUpdatePayload = {
  name?: string
  description?: string
  version?: string
  skill_md?: string
  replace_package?: {
    format: 'zip' | 'markdown'
    filename: string
    content_base64?: string
    content_text?: string
  }
}

export type ProviderKeyStatus = {
  status: 'ready' | 'quota_exhausted' | 'rate_limited' | 'invalid_provider_key'
  scope: 'all' | 'search' | 'fetch' | null
  reset_at: number | null
  message: string | null
}

export type ProviderKeyRow = {
  id: string
  priority: number
  key_hint: string
  updated_at: number | null
  search: ProviderKeyStatus
  fetch: ProviderKeyStatus
}

export type SearchProviderRow = {
  provider: string
  display_name: string
  auth_type?: 'api_key' | 'account'
  supports_search?: boolean
  supports_fetch?: boolean
  supports_max_results?: boolean
  max_results?: number | null
  default_max_results?: number | null
  max_results_limit?: number | null
  available?: boolean
  configured: boolean
  enabled: boolean
  key_hint: string | null
  updated_at: number | null
  usable?: boolean
  fetch_usable?: boolean
  active_key_id?: string | null
  active_fetch_key_id?: string | null
  available_key_count?: number
  available_fetch_key_count?: number
  max_keys?: number
  keys?: ProviderKeyRow[]
  account_id?: string
  account_name?: string
  accounts?: Array<{ id: string; name: string; enabled: boolean }>
  max_query_chars?: number | null
  unavailable_reason?: string | null
}

export type ProviderKeyUpdate = { id?: string; api_key?: string }
export type ProviderKeyDraft = { localId: string; id?: string; apiKey: string; row?: ProviderKeyRow }

export type ProviderSelection = {
  search_providers: string[]
  fetch_provider: string
  max_global_sources?: number
  long_query_policy?: LongQueryPolicy
}

export type ProviderTestResult = {
  success: boolean
  provider?: string
  code?: string
  error?: string
  result_count?: number
  duration_ms?: number
  key_id?: string | null
  operation?: 'search' | 'fetch'
  reset_at?: number | null
}

export type VisionConfig = {
  provider: string
  provider_label: string
  upstream_model: string
  downstream_model: string
  reasoning: string
  api_key_id: string
  api_key_name: string
  configured: boolean
  key_available: boolean
}

export type VisionKeyOption = { id: string; name: string; key_prefix: string }

export type ManageProviderOption = { provider: string; providerLabel?: string; count?: number }
export type ManageModelOption = { id: string; provider: string; enabled: boolean; kind?: string }
export type ModelsManageView = {
  providers?: ManageProviderOption[]
  models?: ManageModelOption[]
  reasoningLevels?: string[]
}

export type ImageTarget = { provider: string; model: string; account_id: string }

export type ImageGenerationConfig = {
  generation: ImageTarget
  editing: ImageTarget | null
  max_images: number
  max_concurrency: number
  retention_hours: number
  storage_mb: number
}

export type ImageModelOption = {
  id: string
  provider: string
  provider_label?: string
  generation: boolean
  editing: boolean
}

export type ImageAccountOption = { id: string; name: string; provider: string; enabled: boolean }

export type ImageConfigView = {
  config: ImageGenerationConfig | null
  defaults: ImageGenerationConfig
  models: ImageModelOption[]
  accounts: ImageAccountOption[]
  generation_error: string | null
  editing_error: string | null
  timeout_seconds: number
}

export type ImageJobImage = { id?: string; url?: string; ref?: string; [key: string]: unknown }
export type ImageJob = {
  job_id?: string
  request_id?: string
  status?: string
  operation?: string
  model?: string
  provider?: string
  created_at?: number
  updated_at?: number
  expires_at?: number
  error?: string | null
  prompt?: string
  images?: ImageJobImage[]
  [key: string]: unknown
}
export type ImageJobStorage = Record<string, unknown>

export type InstallTarget = {
  key: string
  label: string
  path: string
  detected: boolean
  installed: boolean
  supported?: boolean
  note?: string
}

export type InstallOutcome = {
  clientId: string
  label: string
  ok: boolean
  path: string
  error: string | null
}

export type ApiKeyOption = { id: string; name: string; masked: string }

export type InstallInfo = {
  base_url: string
  service: ToolServiceId
  name: string
  version: string
  timeout_seconds: number
  custom?: boolean
  custom_mcp?: CustomMcpDetail
  mcp: { server_name: string; url: string; tools: string[]; bridge_url: string }
  skill?: {
    name: string
    slug?: string
    display_name?: string
    description?: string
    version: string
    standalone?: boolean
    requires_api_key?: boolean
    recommended_variant?: string
    variants?: SkillVariantInfo[]
    docs_url?: string
    files?: string[]
    total_bytes?: number
    source_kind?: 'zip' | 'markdown'
    package_missing?: boolean
    skill_md?: string
  }
}

/* ─── 常量与展示映射 ─────────────────────────────────────────── */

export const PROTOCOL_LABELS: Record<ToolProtocol, string> = { skill: 'Skill', mcp: 'MCP', api: 'API' }

export const SERVICE_NAME: Record<string, string> = {
  'web-search': t('网络搜索'),
  vision: t('视觉分析'),
  'image-generation': t('图片生成'),
  'plugin-builder': t('Agent2API插件制作'),
}

export const SERVICE_DESC: Record<string, string> = {
  'web-search': t('聚合标准搜索服务及已启用搜索能力的账号插件；网页抓取仍使用标准服务。'),
  vision: t('把图片与提示词交给后台配置的视觉模型分析，并把模型回复返回给调用方的大模型。'),
  'image-generation': t('使用已有账号生成或编辑图片，支持任务查询与本机文件保存。'),
  'plugin-builder': t('为本机 AI 编程客户端安装官方插件制作规范与模板，覆盖提供商、定时任务和用量采集三类插件。'),
}

export const PROTOCOL_DESC: Record<ToolProtocol, string> = {
  skill: t('打包为 Agent Skill，由 Agent2API 面板安装到本机客户端目录。'),
  mcp: t('作为远程 MCP 服务，在支持 MCP 的客户端配置里填写地址即可接入。'),
  api: t('提供 REST API，任何能发 HTTP 请求的程序都可以携带网关 Key 直接调用。'),
}

export const CAPABILITY_DESCRIPTIONS: Record<
  string,
  Array<{ title: string; desc: string; params: Array<{ name: string; type: string; desc: string; required: boolean }> }>
> = {
  'web-search': [
    {
      title: t('批量网页搜索'),
      desc: t('批量搜索 1～10 条查询，并发调用后台选中的提供商后合并重复来源。'),
      params: [
        { name: 'queries', type: 'string[]', desc: t('要搜索的查询，每条并发执行（1～10 条）'), required: true },
        { name: 'limit', type: 'number', desc: t('每条查询在每家提供商最多返回的结果数（1～100），不填按后台配置'), required: false },
      ],
    },
    {
      title: t('批量网页抓取'),
      desc: t('批量抓取 1～10 个 URL，使用后台选中的单个抓取提供商。'),
      params: [{ name: 'urls', type: 'string[]', desc: t('要抓取并提取正文的网页 URL（1～10 个）'), required: true }],
    },
  ],
  'image-generation': [
    {
      title: t('生成图片'),
      desc: t('按描述使用已配置的模型生图，默认一张，会消耗账号额度。'),
      params: [
        { name: 'prompt', type: 'string', desc: t('完整的图片要求'), required: true },
        { name: 'request_id', type: 'string', desc: t('本次提交的唯一编号，断线重试使用原编号'), required: true },
      ],
    },
    {
      title: t('编辑图片'),
      desc: t('按参考图修改，仅在配置了可用编辑模型时提供。'),
      params: [
        { name: 'images', type: 'string[]', desc: t('参考图链接或已生成图片 ID；本地桥接还可传文件路径'), required: true },
      ],
    },
    {
      title: t('查询生成结果'),
      desc: t('查询原任务并取回图片，不再次生图或扣费。'),
      params: [{ name: 'job_id / request_id', type: 'string', desc: t('任务编号或原提交编号，至少提供一项'), required: true }],
    },
  ],
  vision: [
    {
      title: t('图片分析'),
      desc: t('把 1～10 张图片与提示词交给后台配置的视觉模型，返回模型回复文本。'),
      params: [
        { name: 'images', type: 'string[]', desc: t('要分析的图片（1～10 张），每张为 http(s) URL 或图片 data URI'), required: true },
        { name: 'prompt', type: 'string', desc: t('提示词，描述要让模型在图片中查看的内容'), required: true },
      ],
    },
  ],
  'plugin-builder': [
    {
      title: t('提供商插件开发'),
      desc: t('编写 Agent 与网页端独立 WASM 提供商插件，包含清单规范、主机能力白名单、SDK 骨架与社区发布流程。'),
      params: [
        { name: 'provider_category', type: 'agent | web', desc: t('选择 Agent 客户端或网页反代分类，严格按声明的精确 HTTPS 域名运行'), required: true },
      ],
    },
    {
      title: t('定时任务插件开发'),
      desc: t('编写内置 QuickJS-NG 沙箱单文件脚本插件，包含头部表单声明、加密密钥字段、执行上下文与打包说明。'),
      params: [
        { name: 'entry', type: 'script.js | .zip', desc: t('单文件脚本 ≤ 256 KB，三端自动渲染表单与操作按钮'), required: true },
      ],
    },
    {
      title: t('用量采集插件开发'),
      desc: t('编写离线只读 WASM 采集插件，包含零网络约束、四项只读能力、目录白名单与增量扫描契约。'),
      params: [
        { name: 'allowed_roots', type: 'AllowedRoot[]', desc: t('仅允许读取白名单目录与用户自定义目录，彻底断网'), required: true },
      ],
    },
  ],
}

export const PROVIDER_KEY_PAGES: Record<string, string> = {
  tavily: 'https://app.tavily.com/home',
  querit: 'https://app.querit.ai/en/dashboard/api-keys',
  firecrawl: 'https://www.firecrawl.dev/app/api-keys',
  ollama: 'https://ollama.com/settings/keys',
}

export const REASONING_LEVELS: readonly string[] = ['off', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']

export const LONG_QUERY_POLICY_LABEL: Record<LongQueryPolicy, string> = {
  truncate: t('自动截断后搜索（推荐）'),
  skip: t('跳过超限提供商'),
  error: t('保留报错提示'),
}

export const MAX_ZIP_BYTES = 10 * 1024 * 1024
export const MAX_MD_BYTES = 1024 * 1024
export const TIMEOUT_MIN_SECONDS = 5
export const TIMEOUT_MAX_SECONDS = 600
export const MAX_GLOBAL_MIN = 20
export const MAX_GLOBAL_MAX = 1000
export const DEFAULT_MAX_GLOBAL = 200
export const MAX_PROVIDER_KEYS_DEFAULT = 5
export const RESERVED_SERVER_NAMES = ['web-search', 'vision', 'agent2api-image-generation', 'plugin-builder']

/** 稳定错误码 → 界面文案（代码是后端口径，文案是中文键，便于扫描进词典） */
const TEST_FAILURE_TEXT: Record<string, string> = {
  invalid_provider_key: t('密钥或账号登录态无效'),
  quota_exhausted: t('额度已用完'),
  rate_limited: t('触发上游限流'),
  timed_out: t('上游请求超时'),
  no_results: t('上游没有返回结果'),
  provider_unavailable: t('提供商暂不可用或配置有误'),
  configuration: t('搜索来源配置不完整'),
  permission_denied: t('当前网关 Key 无权使用所选账号搜索来源'),
  invalid_input: t('请求参数无效'),
}

/* ─── 展示辅助 ─────────────────────────────────────────────── */

export function serviceDisplayName(service: Pick<ToolService, 'id' | 'custom' | 'name' | 'package_name'>): string {
  if (service.custom) return service.name?.trim() || service.package_name || service.id
  return SERVICE_NAME[service.id] || service.id
}

export function serviceDisplayDesc(service: Pick<ToolService, 'id' | 'custom' | 'description'>): string {
  if (service.custom) return service.description?.trim() || ''
  return SERVICE_DESC[service.id] || ''
}

export function customMcpTransportLabel(transport?: CustomMcpTransport): string {
  if (transport === 'stdio') return t('本地命令')
  if (transport === 'sse') return t('远程 SSE')
  return t('远程 HTTP')
}

export function formatBytes(bytes?: number): string {
  if (!bytes || !Number.isFinite(bytes)) return '0 B'
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  if (bytes >= 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${bytes} B`
}

export function formatTime(value: number | null | undefined): string {
  if (!value || !Number.isFinite(value)) return '-'
  try {
    return new Date(value).toLocaleString()
  } catch {
    return '-'
  }
}

export function serviceEntryText(service: Pick<ToolService, 'endpoint' | 'package_name'>): string {
  return service.endpoint || service.package_name
}

/** 「MCP & Skills」页不展示 API 协议条目（固定对外接口，说明在文档页）。 */
export function visibleServices(rows: ToolService[]): ToolService[] {
  return (rows || []).filter(row => row.protocol !== 'api')
}

export function filterServices(rows: ToolService[], tab: ToolTab): ToolService[] {
  return tab === 'all' ? rows : rows.filter(row => row.protocol === tab)
}

export function countInstalledTargets(targets: InstallTarget[]): number {
  return (targets || []).filter(target => target.installed).length
}

export function installedTargetKeys(targets: InstallTarget[]): string[] {
  return (targets || []).filter(target => target.installed).map(target => target.key)
}

export function targetStatusLabel(target: InstallTarget): string {
  if (!target.detected) return t('未检测到')
  return target.installed ? t('已安装') : t('已检测到')
}

/* ─── 自定义 MCP：表单 / JSON 解析 / 校验 ───────────────────── */

let kvRowSeed = 1
export function nextKvRowId(): number {
  return kvRowSeed++
}

export function emptyMcpForm(): CustomMcpFormState {
  return {
    serverName: '',
    displayName: '',
    description: '',
    transport: 'stdio',
    url: '',
    headers: [],
    command: '',
    argsText: '',
    envRows: [],
    cwd: '',
    timeoutText: '60',
  }
}

export function mcpFormFromDetail(mcp: CustomMcpDetail): CustomMcpFormState {
  return {
    serverName: mcp.server_name,
    displayName: mcp.name,
    description: mcp.description || '',
    transport: mcp.transport,
    url: mcp.url || '',
    headers: (mcp.headers || []).map(item => ({ id: nextKvRowId(), key: item.key, value: '', maskedValue: item.masked_value })),
    command: mcp.command || '',
    argsText: (mcp.args || []).join('\n'),
    envRows: (mcp.env || []).map(item => ({ id: nextKvRowId(), key: item.key, value: '', maskedValue: item.masked_value })),
    cwd: mcp.cwd || '',
    timeoutText: String(mcp.timeout_seconds ?? 60),
  }
}

export function toKvInputs(rows: McpKvRow[]): KeyValueInput[] {
  const result: KeyValueInput[] = []
  for (const row of rows) {
    const key = row.key.trim()
    if (!key) continue
    if (row.maskedValue && !row.value) {
      result.push({ key, keep: true })
    } else {
      result.push({ key, value: row.value })
    }
  }
  return result
}

export function splitArgsLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
}

export function validateServerName(name: string): string {
  if (!name || name.length > 64) return t('服务标识长度需为 1～64 个字符')
  if (!/^[A-Za-z0-9_-]+$/.test(name)) return t('服务标识只能包含英文字母、数字、连字符（-）和下划线（_）')
  if (RESERVED_SERVER_NAMES.some(reserved => reserved.toLowerCase() === name.toLowerCase())) {
    return t('服务标识 {name} 与内置服务冲突，请换一个名称', { name })
  }
  return ''
}

export function validateMcpUrl(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return t('远程 MCP 必须填写有效的 HTTP(S) 地址')
  if (trimmed.length > 2048) return t('MCP 地址格式无效')
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return t('远程 MCP 必须填写有效的 HTTP(S) 地址')
  }
  if (!(parsed.protocol === 'http:' || parsed.protocol === 'https:') || !parsed.hostname) {
    return t('远程 MCP 必须填写有效的 HTTP(S) 地址')
  }
  if (parsed.username || parsed.password) return t('MCP 地址不能包含用户名或密码')
  return ''
}

export function parseTimeoutText(text: string): { ok: true; value: number } | { ok: false; error: string } {
  const raw = text.trim()
  if (raw === '') return { ok: true, value: 0 }
  const parsed = Number(raw)
  if (!Number.isInteger(parsed) || (parsed !== 0 && (parsed < TIMEOUT_MIN_SECONDS || parsed > TIMEOUT_MAX_SECONDS))) {
    return { ok: false, error: t('超时需填写 0（跟随客户端默认）或 5～600 之间的整数') }
  }
  return { ok: true, value: parsed }
}

export function validateCustomMcpForm(
  form: CustomMcpFormState,
  options: { editing: boolean },
): { ok: true; payload: CustomMcpSavePayload } | { ok: false; error: string } {
  const cleanServerName = form.serverName.trim()
  if (!options.editing) {
    const nameError = validateServerName(cleanServerName)
    if (nameError) return { ok: false, error: nameError }
  }
  const timeout = parseTimeoutText(form.timeoutText)
  if (!timeout.ok) return { ok: false, error: timeout.error }
  if (form.transport === 'stdio') {
    const command = form.command.trim()
    if (!command) return { ok: false, error: t('请填写启动命令') }
    const payload: CustomMcpSavePayload = {
      ...(options.editing ? {} : { server_name: cleanServerName }),
      name: form.displayName.trim() || cleanServerName || form.serverName.trim(),
      description: form.description.trim(),
      transport: 'stdio',
      timeout_seconds: timeout.value,
      command,
      args: splitArgsLines(form.argsText),
      env: toKvInputs(form.envRows),
      cwd: form.cwd.trim(),
    }
    return { ok: true, payload }
  }
  const urlError = validateMcpUrl(form.url)
  if (urlError) return { ok: false, error: urlError }
  const payload: CustomMcpSavePayload = {
    ...(options.editing ? {} : { server_name: cleanServerName }),
    name: form.displayName.trim() || cleanServerName || form.serverName.trim(),
    description: form.description.trim(),
    transport: form.transport,
    timeout_seconds: timeout.value,
    url: form.url.trim(),
    headers: toKvInputs(form.headers),
  }
  return { ok: true, payload }
}

/* ─── 自定义 MCP：粘贴 JSON 解析（与桌面 tools-mcp-json-parse.ts 同口径） */

export type ParsedMcpCandidate = {
  server_name: string
  payload: CustomMcpSavePayload
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function toKvList(value: unknown): KeyValueInput[] {
  const obj = asRecord(value)
  if (!obj) return []
  const items: KeyValueInput[] = []
  for (const [rawKey, rawVal] of Object.entries(obj)) {
    const key = rawKey.trim()
    if (!key) continue
    if (typeof rawVal === 'string' || typeof rawVal === 'number' || typeof rawVal === 'boolean') {
      items.push({ key, value: String(rawVal) })
    }
  }
  return items
}

export function sanitizeServerName(raw: string): string {
  return raw
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
}

function looksLikeSingleServer(obj: Record<string, unknown>): boolean {
  return 'command' in obj || 'url' in obj || 'httpUrl' in obj || 'serverUrl' in obj || 'transport' in obj
}

function parseSingleEntry(serverName: string, raw: Record<string, unknown>): ParsedMcpCandidate | null {
  const rawType = asString(raw.type || raw.transport).toLowerCase()
  const url = asString(raw.httpUrl || raw.url || raw.serverUrl)
  const rawCommand = raw.command

  let transport: CustomMcpTransport
  let command = ''
  let args: string[] = []
  const cwd = asString(raw.cwd)
  let headers: KeyValueInput[] = []
  let env: KeyValueInput[] = []

  if (Array.isArray(rawCommand)) {
    const parts = rawCommand.filter((item): item is string => typeof item === 'string' && item.length > 0)
    if (!parts.length) return null
    transport = 'stdio'
    command = parts[0]
    args = parts.slice(1)
    env = toKvList(raw.environment || raw.env)
  } else if (typeof rawCommand === 'string' && rawCommand.trim()) {
    transport = 'stdio'
    command = rawCommand.trim()
    args = Array.isArray(raw.args) ? raw.args.filter((item): item is string => typeof item === 'string') : []
    env = toKvList(raw.env || raw.environment)
  } else if (url) {
    transport = rawType === 'sse' ? 'sse' : 'http'
    headers = toKvList(raw.headers || raw.http_headers)
  } else {
    return null
  }

  let timeoutSeconds = 60
  if (typeof raw.tool_timeout_sec === 'number' && raw.tool_timeout_sec >= 5 && raw.tool_timeout_sec <= 600) {
    timeoutSeconds = Math.round(raw.tool_timeout_sec)
  } else if (typeof raw.timeoutMs === 'number' && raw.timeoutMs >= 5000) {
    timeoutSeconds = Math.min(600, Math.max(5, Math.round(raw.timeoutMs / 1000)))
  } else if (typeof raw.toolCallTimeoutMs === 'number' && raw.toolCallTimeoutMs >= 5000) {
    timeoutSeconds = Math.min(600, Math.max(5, Math.round(raw.toolCallTimeoutMs / 1000)))
  } else if (typeof raw.timeout === 'number' && raw.timeout >= 5000) {
    timeoutSeconds = Math.min(600, Math.max(5, Math.round(raw.timeout / 1000)))
  }

  const cleanName = sanitizeServerName(serverName || asString(raw.serverName) || asString(raw.name))
  return {
    server_name: cleanName,
    payload: {
      server_name: cleanName,
      name: asString(raw.name) || cleanName,
      description: asString(raw.description),
      transport,
      url: transport === 'stdio' ? '' : url,
      headers: transport === 'stdio' ? [] : headers,
      command: transport === 'stdio' ? command : '',
      args: transport === 'stdio' ? args : [],
      env: transport === 'stdio' ? env : [],
      cwd: transport === 'stdio' ? cwd : '',
      timeout_seconds: timeoutSeconds,
      enabled: raw.disabled === true ? false : true,
    },
  }
}

export function parseMcpJsonSnippet(rawText: string): { items: ParsedMcpCandidate[]; error?: string } {
  const trimmed = rawText.trim()
  if (!trimmed) return { items: [], error: t('请先粘贴 JSON 配置') }
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    try {
      parsed = JSON.parse(`{${trimmed.replace(/,\s*$/, '')}}`)
    } catch {
      return { items: [], error: t('JSON 格式无法解析，请检查引号、逗号和括号是否完整') }
    }
  }
  const root = asRecord(parsed)
  if (!root) return { items: [], error: t('请粘贴 JSON 对象格式的配置') }

  const collectEntries = (map: Record<string, unknown>): ParsedMcpCandidate[] => {
    const items: ParsedMcpCandidate[] = []
    const seen = new Set<string>()
    let idx = 1
    for (const [key, value] of Object.entries(map)) {
      const entry = asRecord(value)
      if (!entry) continue
      const candidate = parseSingleEntry(key, entry)
      if (!candidate) continue
      let name = candidate.server_name || `mcp-${idx}`
      while (seen.has(name.toLowerCase())) {
        idx += 1
        name = `${candidate.server_name || 'mcp'}-${idx}`
      }
      seen.add(name.toLowerCase())
      candidate.server_name = name
      candidate.payload.server_name = name
      if (!candidate.payload.name) candidate.payload.name = name
      items.push(candidate)
      idx += 1
    }
    return items
  }

  const wrapped = asRecord(root.mcpServers) || asRecord(root.mcp) || asRecord(root.servers) || asRecord(root.mcp_servers)
  if (wrapped) {
    const items = collectEntries(wrapped)
    if (!items.length) return { items: [], error: t('未在配置里找到有效的 MCP 服务（需要 command 或 url）') }
    return { items }
  }
  if (looksLikeSingleServer(root)) {
    const candidate = parseSingleEntry('', root)
    if (!candidate) return { items: [], error: t('缺少启动命令（command）或服务地址（url）') }
    return { items: [candidate] }
  }
  const items = collectEntries(root)
  if (!items.length) return { items: [], error: t('未识别到有效的 MCP 配置，请确认包含 command 或 url 字段') }
  return { items }
}

/* ─── 自定义 Skill：文件校验与提交载荷 ─────────────────────── */

export function validateSkillFile(filename: string, size: number): { format?: 'zip' | 'markdown'; error?: string } {
  const lower = (filename || '').toLowerCase()
  const isZip = lower.endsWith('.zip')
  const isMd = lower.endsWith('.md')
  if (!isZip && !isMd) return { error: t('仅支持上传 .zip 压缩包或 .md（SKILL.md）文件') }
  if (isZip && size > MAX_ZIP_BYTES) return { error: t('Skill 压缩包不能超过 10 MB') }
  if (isMd && size > MAX_MD_BYTES) return { error: t('SKILL.md 文件不能超过 1 MB') }
  return { format: isZip ? 'zip' : 'markdown' }
}

export function skillUploadPayload(input: {
  slug: string
  name: string
  description: string
  version: string
  staged: SkillPackageFile
}): CustomSkillUploadPayload {
  const cleanSlug = input.slug.trim()
  return {
    slug: cleanSlug,
    name: input.name.trim() || cleanSlug,
    description: input.description.trim(),
    version: input.version.trim() || '1.0.0',
    format: input.staged.format,
    filename: input.staged.filename,
    content_base64: input.staged.content_base64,
    content_text: input.staged.content_text,
  }
}

export function skillReplacePackage(staged: SkillPackageFile): NonNullable<CustomSkillUpdatePayload['replace_package']> {
  return {
    format: staged.format,
    filename: staged.filename,
    content_base64: staged.content_base64,
    content_text: staged.content_text,
  }
}

/* ─── 上游提供商：密钥草稿 / 选择校验 / 测试结果 ───────────── */

export function providerKeyDrafts(provider: SearchProviderRow): ProviderKeyDraft[] {
  return (provider.keys || []).map(row => ({ localId: row.id, id: row.id, apiKey: '', row }))
}

export function providerKeysPayload(drafts: ProviderKeyDraft[]): ProviderKeyUpdate[] {
  return drafts.map(draft => ({ id: draft.id, api_key: draft.apiKey.trim() || undefined }))
}

export function providerReady(provider: SearchProviderRow, operation: 'search' | 'fetch' = 'search'): boolean {
  return provider.enabled && provider.configured && (operation === 'search' ? provider.usable : provider.fetch_usable) !== false
}

export function validateProviderSelection(
  selection: ProviderSelection,
  maxGlobalDraft: string,
): { ok: true; value: ProviderSelection } | { ok: false; error: string } {
  if (!selection.search_providers.length) return { ok: false, error: t('批量网页搜索至少选择一个提供商') }
  const maxGlobal = Number(String(maxGlobalDraft).trim())
  if (!Number.isInteger(maxGlobal) || maxGlobal < MAX_GLOBAL_MIN || maxGlobal > MAX_GLOBAL_MAX) {
    return { ok: false, error: t('单次汇总总条数上限需在 20～1000 之间') }
  }
  return {
    ok: true,
    value: {
      ...selection,
      max_global_sources: maxGlobal,
      long_query_policy: selection.long_query_policy || 'truncate',
    },
  }
}

export function validateMaxResults(raw: string, maxLimit: number): { ok: true; value: number | null } | { ok: false; error: string } {
  const trimmed = raw.trim()
  if (!trimmed) return { ok: true, value: null }
  const parsed = Number(trimmed)
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > maxLimit) {
    return { ok: false, error: t('单次最多返回条数需在 1～{max} 之间', { max: maxLimit }) }
  }
  return { ok: true, value: parsed }
}

export function testFailureText(result: ProviderTestResult): string {
  const text = result.code ? TEST_FAILURE_TEXT[result.code] || '' : ''
  if (result.code === 'quota_exhausted' || result.code === 'rate_limited') {
    const extra = result.reset_at
      ? t('恢复时间：{time}', { time: formatTime(result.reset_at) })
      : result.code === 'quota_exhausted'
        ? t('上游未提供恢复时间')
        : ''
    return [text, extra].filter(Boolean).join(' · ')
  }
  return result.error || text || t('连接测试失败')
}

export function toggleListValue(list: string[], value: string): string[] {
  return list.includes(value) ? list.filter(item => item !== value) : [...list, value]
}

/* ─── 安装 / 卸载 ─────────────────────────────────────────── */

export function isStandaloneSkill(service: Pick<ToolService, 'standalone' | 'id'>): boolean {
  return service.standalone === true || service.id === 'plugin-builder'
}

export function installNoApiKeyNeeded(service: ToolService, mode: 'skill' | 'mcp'): boolean {
  if (mode === 'skill' && (isStandaloneSkill(service) || service.requires_api_key === false)) return true
  if (mode === 'skill' && service.custom === true) return true
  if (mode === 'mcp' && service.custom === true) return true
  return false
}

export function installWaitHint(targets: InstallTarget[], selected: string[]): boolean {
  return selected.some(key => targets.some(target => target.key === key && target.key === 'dsh'))
}

export function summarizeOutcomes(results: InstallOutcome[]): { ok: number; failed: InstallOutcome[] } {
  return { ok: results.filter(item => item.ok).length, failed: results.filter(item => !item.ok) }
}

export function emptyImageTarget(): ImageTarget {
  return { provider: '', model: '', account_id: '' }
}

export function imageConfigSaveBlocked(draft: ImageGenerationConfig | null): boolean {
  if (!draft) return true
  if (!draft.generation.model) return true
  if (draft.editing && !draft.editing.model) return true
  return false
}

export function imageJobImages(job: ImageJob): ImageJobImage[] {
  return Array.isArray(job.images) ? job.images.filter(image => image && typeof image === 'object') : []
}

export function imageJobDownloadName(image: ImageJobImage): string {
  const id = image.id || 'image'
  const url = typeof image.url === 'string' ? image.url : ''
  const ext = url.toLowerCase().endsWith('.jpg') || url.toLowerCase().endsWith('.jpeg') ? 'jpg' : 'png'
  return `image-${id}.${ext}`
}
