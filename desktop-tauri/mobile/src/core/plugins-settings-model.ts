/**
 * 插件设置写能力的纯逻辑（手机端，N-16）。
 *
 * 这里不碰网络 / React / 全局状态，只做三件事：
 *   · 插件设置 / 运行容量 / 出网代理的**类型与归一**（容错旧网关缺字段）；
 *   · 表单校验（检查间隔 1–1440；容量字段与后端 `CapacitySettings::validate` 同一套边界）；
 *   · 出网代理的「下拉值 ↔ 保存载荷」双向映射（系统代理 / 直连 / `pool:<id>`）。
 *
 * 之所以拆出来：`api-plugin-settings.ts` 顶层 import 了 `client.ts`，而
 * `node --test` 直接跑 TS 时不想把浏览器侧的 fetch / localStorage 初始化拖进来。
 * 本文件零 import，单测直接 import 即可。
 */

/* ─── 插件设置（GET/PATCH /api/plugins/settings）──────────────── */

/** `plugin_host::settings::SettingsMode`：follow = 跟随软件，custom = 独立配置 */
export type PluginSettingsMode = 'follow' | 'custom'

export type PluginSettings = {
  channelMode: PluginSettingsMode
  checkMode: PluginSettingsMode
  autoCheck: boolean
  interval: number
  stable: boolean
  beta: boolean
  autoUpdate: boolean
  /** `PATCH` 回包带：写入磁盘失败时仍为 false（本次运行内已生效）。 */
  saved?: boolean
}

/** 写载荷：只带要改的字段，服务端按 patch 合并。 */
export type PluginSettingsPatch = {
  channelMode?: PluginSettingsMode
  checkMode?: PluginSettingsMode
  autoCheck?: boolean
  interval?: number
  stable?: boolean
  beta?: boolean
  autoUpdate?: boolean
}

export const CHECK_INTERVAL_MIN = 1
export const CHECK_INTERVAL_MAX = 1440

/** 检查间隔输入校验（与桌面 `plugins-settings.tsx::saveInterval` 同口径）。 */
export function validateCheckInterval(
  raw: string | number,
): { ok: true; value: number } | { ok: false; reason: 'empty' | 'not-integer' | 'range' } {
  const text = typeof raw === 'number' ? String(raw) : raw.trim()
  if (!text) return { ok: false, reason: 'empty' }
  const value = Number(text)
  if (!Number.isInteger(value)) return { ok: false, reason: 'not-integer' }
  if (value < CHECK_INTERVAL_MIN || value > CHECK_INTERVAL_MAX) return { ok: false, reason: 'range' }
  return { ok: true, value }
}

/** 检查计划摘要（设置页副标题与弹层顶部共用）。 */
export function checkPlanSummary(settings: PluginSettings | null, t: (key: string, params?: Record<string, string | number>) => string): string {
  if (!settings) return '—'
  return settings.autoCheck
    ? t('每 {n} 分钟', { n: settings.interval })
    : t('已关闭自动检查')
}

/* ─── 更新通道（三档，避免「两个都关」的非法态）────────────────── */

export type ChannelChoice = 'stable' | 'beta' | 'both'

export function channelChoiceOf(settings: PluginSettings | null): ChannelChoice {
  if (!settings) return 'stable'
  if (settings.stable && settings.beta) return 'both'
  return settings.beta ? 'beta' : 'stable'
}

export function channelPatchOf(choice: ChannelChoice): { stable: boolean; beta: boolean } {
  if (choice === 'both') return { stable: true, beta: true }
  if (choice === 'beta') return { stable: false, beta: true }
  return { stable: true, beta: false }
}

/* ─── 运行容量（GET/PATCH /api/plugins/capacity）──────────────── */

export type PluginCapacityMode = 'auto' | 'manual'

export type PluginCapacitySettings = {
  mode: PluginCapacityMode
  maxConversations: number
  maxInteractive: number
  maxBackground: number
  backgroundPerProvider: number
  maxImages: number
  maxConnections: number
  memoryMib: number
  queueRequests: number
  queueMemoryMib: number
  queueWaitSeconds: number
  providerLimits: Record<string, number>
}

export type PluginCapacityEffective = {
  conversations?: number
  interactive?: number
  background?: number
  backgroundPerProvider?: number
  images?: number
  connections?: number
  memoryBytes?: number
  queueRequests?: number
  queueBytes?: number
  queueWaitSeconds?: number
  cpuPressure?: boolean
  memoryPressure?: boolean
}

export type PluginCapacityUsage = {
  conversations?: number
  interactive?: number
  background?: number
  images?: number
  connections?: number
  memoryBytes?: number
  queued?: number
  queueBytes?: number
  requests?: number
  imageRequests?: number
}

export type PluginCapacitySnapshot = {
  settings?: Partial<PluginCapacitySettings> & Record<string, unknown>
  effective?: PluginCapacityEffective
  usage?: PluginCapacityUsage
  resources?: Record<string, unknown>
  revision?: string
  error?: string | null
  rejected?: number
}

export type CapacityFieldKey = Exclude<keyof PluginCapacitySettings, 'mode' | 'providerLimits'>

export type CapacityField = {
  key: CapacityFieldKey
  label: string
  min: number
  max: number
}

/** 与桌面 `RuntimeCapacityPanel` 的字段顺序 / 边界逐项一致。 */
export const CAPACITY_FIELDS: ReadonlyArray<CapacityField> = [
  { key: 'maxConversations', label: '对话并发上限', min: 1, max: 4096 },
  { key: 'maxInteractive', label: '登录与续期并发', min: 4, max: 256 },
  { key: 'maxBackground', label: '后台任务并发', min: 1, max: 256 },
  { key: 'backgroundPerProvider', label: '单提供商后台并发', min: 1, max: 64 },
  { key: 'maxImages', label: '图片任务并发', min: 1, max: 128 },
  { key: 'maxConnections', label: '出站连接上限', min: 64, max: 32768 },
  { key: 'memoryMib', label: '运行内存预算（MiB）', min: 0, max: 262144 },
  { key: 'queueRequests', label: '排队请求上限', min: 1, max: 16384 },
  { key: 'queueMemoryMib', label: '排队内存上限（MiB）', min: 8, max: 4096 },
  { key: 'queueWaitSeconds', label: '最长排队时间（秒）', min: 1, max: 120 },
]

/** 后端 `CapacitySettings::default()` 的同一份默认值。 */
export const DEFAULT_CAPACITY_SETTINGS: PluginCapacitySettings = {
  mode: 'auto',
  maxConversations: 1024,
  maxInteractive: 64,
  maxBackground: 32,
  backgroundPerProvider: 8,
  maxImages: 16,
  maxConnections: 4096,
  memoryMib: 0,
  queueRequests: 2048,
  queueMemoryMib: 512,
  queueWaitSeconds: 10,
  providerLimits: {},
}

function finiteNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

/** 把快照里的 `settings` 补成完整草稿（缺字段回落默认值，非法 providerLimits 丢弃）。 */
export function normalizeCapacitySettings(raw: unknown): PluginCapacitySettings {
  const source = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {}
  const providerLimits: Record<string, number> = {}
  if (typeof source.providerLimits === 'object' && source.providerLimits !== null) {
    for (const [key, value] of Object.entries(source.providerLimits as Record<string, unknown>)) {
      if (typeof value === 'number' && Number.isFinite(value) && value > 0) providerLimits[key] = value
    }
  }
  return {
    mode: source.mode === 'manual' ? 'manual' : 'auto',
    maxConversations: finiteNumber(source.maxConversations, DEFAULT_CAPACITY_SETTINGS.maxConversations),
    maxInteractive: finiteNumber(source.maxInteractive, DEFAULT_CAPACITY_SETTINGS.maxInteractive),
    maxBackground: finiteNumber(source.maxBackground, DEFAULT_CAPACITY_SETTINGS.maxBackground),
    backgroundPerProvider: finiteNumber(source.backgroundPerProvider, DEFAULT_CAPACITY_SETTINGS.backgroundPerProvider),
    maxImages: finiteNumber(source.maxImages, DEFAULT_CAPACITY_SETTINGS.maxImages),
    maxConnections: finiteNumber(source.maxConnections, DEFAULT_CAPACITY_SETTINGS.maxConnections),
    memoryMib: finiteNumber(source.memoryMib, DEFAULT_CAPACITY_SETTINGS.memoryMib),
    queueRequests: finiteNumber(source.queueRequests, DEFAULT_CAPACITY_SETTINGS.queueRequests),
    queueMemoryMib: finiteNumber(source.queueMemoryMib, DEFAULT_CAPACITY_SETTINGS.queueMemoryMib),
    queueWaitSeconds: finiteNumber(source.queueWaitSeconds, DEFAULT_CAPACITY_SETTINGS.queueWaitSeconds),
    providerLimits,
  }
}

export type CapacityDraft = Record<CapacityFieldKey, string>

export function capacityDraftFrom(settings: PluginCapacitySettings): CapacityDraft {
  const draft = {} as CapacityDraft
  for (const field of CAPACITY_FIELDS) draft[field.key] = String(settings[field.key])
  return draft
}

export type CapacityFieldError = {
  key: CapacityFieldKey
  reason: 'empty' | 'not-integer' | 'range' | 'memory'
  min?: number
  max?: number
}

/**
 * 容量草稿校验。错误形状与后端 400 文案对应的字段位置一致：
 * 运行内存只允许 0（自动）或 128–262144（后端 `validate` 的专门分支）。
 */
export function validateCapacityDraft(
  draft: CapacityDraft,
): { ok: true; fields: Record<CapacityFieldKey, number> } | { ok: false; error: CapacityFieldError } {
  const fields = {} as Record<CapacityFieldKey, number>
  for (const field of CAPACITY_FIELDS) {
    const text = String(draft[field.key] ?? '').trim()
    if (!text) return { ok: false, error: { key: field.key, reason: 'empty' } }
    const value = Number(text)
    if (!Number.isInteger(value)) return { ok: false, error: { key: field.key, reason: 'not-integer' } }
    if (field.key === 'memoryMib') {
      if (value !== 0 && (value < 128 || value > 262144)) {
        return { ok: false, error: { key: field.key, reason: 'memory', min: 128, max: 262144 } }
      }
    } else if (value < field.min || value > field.max) {
      return { ok: false, error: { key: field.key, reason: 'range', min: field.min, max: field.max } }
    }
    fields[field.key] = value
  }
  return { ok: true, fields }
}

/** 校验通过后把可变字段合并回原设置（保留 mode 与 providerLimits）。 */
export function buildCapacitySettings(
  base: PluginCapacitySettings,
  values: Pick<PluginCapacitySettings, 'mode'> & Record<CapacityFieldKey, number>,
): PluginCapacitySettings {
  const next: PluginCapacitySettings = {
    mode: values.mode === 'manual' ? 'manual' : 'auto',
    maxConversations: values.maxConversations,
    maxInteractive: values.maxInteractive,
    maxBackground: values.maxBackground,
    backgroundPerProvider: values.backgroundPerProvider,
    maxImages: values.maxImages,
    maxConnections: values.maxConnections,
    memoryMib: values.memoryMib,
    queueRequests: values.queueRequests,
    queueMemoryMib: values.queueMemoryMib,
    queueWaitSeconds: values.queueWaitSeconds,
    providerLimits: { ...base.providerLimits },
  }
  return next
}

/** 运行容量两值是否等价（`providerLimits` 键序无关）。 */
export function capacitySettingsEqual(a: PluginCapacitySettings, b: PluginCapacitySettings): boolean {
  if (a.mode !== b.mode) return false
  for (const field of CAPACITY_FIELDS) {
    if (a[field.key] !== b[field.key]) return false
  }
  const keysA = Object.keys(a.providerLimits).sort()
  const keysB = Object.keys(b.providerLimits).sort()
  if (keysA.length !== keysB.length) return false
  return keysA.every((key, index) => key === keysB[index] && a.providerLimits[key] === b.providerLimits[key])
}

/* ─── 出网代理（GET/POST /api/update/proxy + GET /api/proxies/pool）── */

export type UpdateProxyConfig = {
  source?: string
  proxyId?: string
  listenerUid?: string
}

/** 服务端 `describe_account_proxy` 的公开形态（null = 系统代理）。 */
export type UpdateProxyDescription = {
  source?: string
  label?: string
  error?: string | null
  protocol?: string
  host?: string
  port?: number | null
  nonDirect?: boolean
  config?: UpdateProxyConfig | null
}

export type UpdateProxyState = {
  proxy?: UpdateProxyDescription | null
}

export type ProxyPoolItem = {
  id: string
  name?: string
  source?: string
  enabled?: boolean
  protocol?: string
  host?: string
  port?: number | null
  resolved?: { protocol?: string; host?: string; port?: number | null; label?: string } | null
  resolveError?: string | null
  usedBy?: unknown[]
}

/** POST /api/update/proxy 的 `proxy` 字段：null = 系统代理；direct = 直连；pool = 代理池条目。 */
export type UpdateProxyPayload =
  | null
  | { source: 'direct' }
  | { source: 'pool'; proxyId: string }

export type UpdateProxySaveResult = {
  proxy?: UpdateProxyDescription | null
  saved?: boolean
}

/** 下拉里与代理池条目值域分开的占位值（与桌面 `update-shared.ts` 一致）。 */
export const PROXY_DIRECT_VALUE = '__proxy_direct__'
export const PROXY_OTHER_VALUE = '__proxy_other__'
export const PROXY_POOL_PREFIX = 'pool:'

type Translate = (key: string, params?: Record<string, string | number>) => string

/** 代理条目的地址文案：优先实时解析后的协议地址。 */
export function proxyPoolAddress(item: ProxyPoolItem): string {
  const proxy = item.resolved || item
  if (proxy.protocol && proxy.host && proxy.port) {
    const host = String(proxy.host).includes(':') && !String(proxy.host).startsWith('[') ? `[${proxy.host}]` : String(proxy.host)
    return `${String(proxy.protocol).toLowerCase()}://${host}:${proxy.port}`
  }
  return item.resolved?.label || ''
}

/** 代理池下拉项文案：`名字（EasyClash · 地址 · n 个账号在用 · 已禁用）`。 */
export function proxyPoolItemLabel(item: ProxyPoolItem, t: Translate): string {
  const name = item.name || item.id
  const usedCount = Array.isArray(item.usedBy) ? item.usedBy.length : 0
  const parts = [
    item.source === 'clash' ? 'EasyClash' : '',
    item.resolveError ? t('解析失败') : proxyPoolAddress(item),
    usedCount > 0 ? t('{n} 个账号在用', { n: usedCount }) : '',
    item.enabled === false ? t('已禁用') : '',
  ].filter(Boolean)
  return parts.length ? t('{name}（{parts}）', { name, parts: parts.join(' · ') }) : name
}

/** 当前代理描述 → 下拉值。坏形状（未知 source / 缺 config）落到 `__proxy_other__`，绝不回落默认项。 */
export function proxyChoiceFromDescription(proxy: UpdateProxyDescription | null | undefined): string {
  if (!proxy) return ''
  const source = proxy.config?.source || proxy.source
  if (source === 'direct') return PROXY_DIRECT_VALUE
  if (source === 'pool' && proxy.config?.proxyId) return `${PROXY_POOL_PREFIX}${proxy.config.proxyId}`
  if (source && source !== 'system') return PROXY_OTHER_VALUE
  return ''
}

/** 下拉值 → 保存载荷。返回 null 表示这一项不可保存（`__proxy_other__` / 未知值）。 */
export function proxyPayloadForChoice(choice: string): UpdateProxyPayload | undefined {
  if (choice === '') return null
  if (choice === PROXY_DIRECT_VALUE) return { source: 'direct' }
  if (choice.startsWith(PROXY_POOL_PREFIX)) {
    const proxyId = choice.slice(PROXY_POOL_PREFIX.length).trim()
    if (!proxyId) return undefined
    return { source: 'pool', proxyId }
  }
  return undefined
}

export type ProxyChoice = {
  value: string
  label: string
  disabled?: boolean
}

/**
 * 构建出网代理下拉：系统代理 / 直连 / 代理池条目；当前值是「其它」（自定义 / Clash 监听器）
 * 时补一条只读占位，保证触发器能显示真实标签而不是空白。
 */
export function buildProxyChoices(
  proxy: UpdateProxyDescription | null | undefined,
  pool: ProxyPoolItem[] | null,
  t: Translate,
): { current: string; choices: ProxyChoice[]; broken: boolean; error: string } {
  const current = proxyChoiceFromDescription(proxy)
  const choices: ProxyChoice[] = [
    { value: '', label: t('系统代理') },
    { value: PROXY_DIRECT_VALUE, label: t('直连') },
  ]
  for (const item of pool ?? []) {
    choices.push({
      value: `${PROXY_POOL_PREFIX}${item.id}`,
      label: proxyPoolItemLabel(item, t),
      disabled: item.enabled === false || Boolean(item.resolveError),
    })
  }
  if (current === PROXY_OTHER_VALUE) {
    choices.push({
      value: PROXY_OTHER_VALUE,
      label: proxy?.label || t('自定义代理'),
      disabled: true,
    })
  }
  return {
    current,
    choices,
    broken: Boolean(proxy?.error),
    error: proxy?.error || '',
  }
}

/** 出网代理当前值的一句话摘要（设置页副标题 / 弹层顶部）。 */
export function proxyDisplayLabel(
  proxy: UpdateProxyDescription | null | undefined,
  t: Translate,
): string {
  if (!proxy) return t('系统代理')
  const source = proxy.config?.source || proxy.source
  if (source === 'direct') return proxy.label || t('直连')
  if (source === 'system') return t('系统代理')
  return proxy.label || t('指定代理')
}
