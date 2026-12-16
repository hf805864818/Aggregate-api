/**
 * 手机端 AI 助手工具集：定义（给模型看的 JSON Schema）+ 执行器（调用网关既有管理接口）。
 *
 * 与桌面端 `ui-islands/src/islands/assistant-tools.ts` 同一份工具契约（19 个 ID，
 * 与后端 `config::ALL_TOOL_IDS` / 手机设置页 `MOBILE_ASSISTANT_TOOLS` 对齐）：
 *   · 只读 / 余额 / 附件读取等纯工具直接复用 `ui-shared/assistant-*` 的同一份
 *     定义与结果裁剪（手机只注入 HTTP API 适配器，不经过桌面桥）；
 *   · 写入 / 测试 / 图片 / 账号顺序 / 账号导入使用手机端已有 API 封装；
 *   · 所有 19 只工具在手机端都映射到网关 HTTP 管理接口（无桌面本地桥独占项），
 *     因此 `MOBILE_UNEXECUTABLE_TOOL_IDS` 为空 —— 若后续新增桌面独有工具，
 *     把它登记进该表即可在组装 definitions 时过滤掉、不下发。
 */

import { t } from './i18n'
import { apiCall } from './client'
import {
  fetchAccounts,
  fetchAccountConnections,
  fetchAccountUsage,
  fetchUsageSnapshot,
  fetchRoutingQueue,
  fetchManageModels,
  fetchCustomProviders,
  saveCustomProviderModels,
  setModelEnabled,
  saveModelMapping,
  removeModelMapping,
  testModelOnline,
  reorderAccounts,
  setAccountEnabled,
  type AssistantImageAsset,
  type AssistantTextFile,
  type CustomProviderSummary,
} from './api'
import { setModelCapabilities } from './models-api'
import {
  buildCustomManageModels,
  customProviderDraft,
  customProviderSavePayload,
  isCustomProviderId,
  patchCustomModel,
  removeCustomMapping,
  setCustomBinding,
} from './models-catalog'
import { reportSummaryPath, type ReportRange } from './report-logic'
import { MOBILE_ASSISTANT_TOOLS, type ToolPlan } from './assistant-chat'
import {
  buildToolDefinitions,
  parseToolArguments,
  type OpenAiToolDefinition,
  type ToolKind,
} from './assistant-tool-policy'
import {
  createAssistantReadTools,
  type AssistantReadApi,
  type QueryParams,
} from '../../../ui-shared/assistant-read-tools'
import { createBalanceTool } from '../../../ui-shared/assistant-read-balance'
import { createModelListTool, type AssistantModelView } from '../../../ui-shared/assistant-read-models'
import { createAssistantImageTools, type ImageToolContext } from '../../../ui-shared/assistant-image-tools'
import {
  createAccountImportTool,
  createAttachmentReadTool,
} from '../../../ui-shared/assistant-account-import-tools'
import {
  checkToolSignal,
  providerGroups,
  runToolBatch,
} from '../../../ui-shared/assistant-tool-execution'
import {
  accountName,
  accountsOf,
  findAccount,
  safeText,
} from '../../../ui-shared/assistant-read-data'
import { CAPABILITY_KEYS } from '../../../ui-shared/model-capability'

export type MobileToolResult = {
  text: string
  summary: string
  images?: AssistantImageAsset[]
}

export type MobileToolContext = ImageToolContext & {
  session: string
  images: string[]
  files: AssistantTextFile[]
  confirmed: boolean
  apiKey?: string
  signal?: AbortSignal
}

export type MobileAssistantTool = {
  id: string
  label: string
  kind: ToolKind
  desc: string
  params: Record<string, unknown>
  plan?: (args: Record<string, unknown>) => ToolPlan
  redactArgs?: (args: Record<string, unknown>) => Record<string, unknown>
  run: (args: Record<string, unknown>, context?: MobileToolContext) => Promise<MobileToolResult>
}

/** 桌面端独有、手机端无法执行的工具 ID（当前为空：19 只全部映射到 HTTP API）。 */
export const MOBILE_UNEXECUTABLE_TOOL_IDS: readonly string[] = []

/** 手机端可执行且在设置页出现的工具 ID（顺序 = 设置页清单顺序）。 */
export const MOBILE_EXECUTABLE_TOOL_IDS: readonly string[] = MOBILE_ASSISTANT_TOOLS
  .map(tool => tool.id)
  .filter(id => !MOBILE_UNEXECUTABLE_TOOL_IDS.includes(id))

function str(value: unknown, max = 256): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}
function bool(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined
}
function num(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}
function list(value: unknown): Array<Record<string, unknown>> {
  return Array.isArray(value)
    ? value.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object' && !Array.isArray(item))
    : []
}
function errorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.replace(/^Error:\s*/, '')
}
function queryString(query: QueryParams): string {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) params.set(key, String(value))
  return params.toString()
}

/* ─── 只读工具 API 适配器（手机端全部走 HTTP 管理接口） ───────── */

const readApi: AssistantReadApi = {
  accounts: () => fetchAccounts(),
  usageSnapshot: () => fetchUsageSnapshot(),
  connections: () => fetchAccountConnections(),
  routingQueue: model => fetchRoutingQueue(model),
  usageReport: (range, dates, options) => {
    const built = reportSummaryPath({
      range: range as ReportRange,
      dates,
      ...(options?.apiKey ? { apiKey: options.apiKey } : {}),
    })
    if (!built.ok) throw new Error(built.error)
    return apiCall(built.path)
  },
  requestLogs: query => apiCall(`/api/stats/requests?${queryString(query)}`),
  runtimeLogs: query => apiCall(`/api/logs?${queryString(query)}`),
}

async function readModels(): Promise<AssistantModelView> {
  const [manage, custom] = await Promise.all([
    fetchManageModels(),
    fetchCustomProviders().catch(() => ({ providers: [] as CustomProviderSummary[] })),
  ])
  if (!Array.isArray(manage?.models) || !Array.isArray(manage?.mappings)) {
    throw new Error(t('读取模型清单失败'))
  }
  const models: Array<Record<string, unknown>> = manage.models.slice() as unknown as Array<Record<string, unknown>>
  const mappings: Array<Record<string, unknown>> = manage.mappings.slice() as unknown as Array<Record<string, unknown>>
  const providers: Array<Record<string, unknown>> = Array.isArray(manage.providers)
    ? manage.providers.slice() as unknown as Array<Record<string, unknown>>
    : []
  const customProviders = Array.isArray(custom?.providers) ? custom.providers : []
  for (const provider of customProviders) {
    const id = str(provider?.id)
    if (!id) continue
    const label = str(provider.name) || str(provider.label) || id
    providers.push({ provider: id, providerLabel: label })
    for (const row of buildCustomManageModels([provider])) {
      models.push({ ...row, provider: id, providerLabel: label } as unknown as Record<string, unknown>)
    }
    for (const mapping of Array.isArray(provider.mappings) ? provider.mappings : []) {
      const alias = str(mapping?.alias)
      const target = str(mapping?.target)
      if (!alias || !target) continue
      mappings.push({
        provider: id,
        providerLabel: label,
        alias,
        target,
        enabled: mapping?.enabled !== false,
        reasoning: typeof mapping?.reasoning === 'string' ? mapping.reasoning : '',
        isDefault: alias.toLowerCase() === target.toLowerCase(),
      })
    }
  }
  return { models, mappings, providers } as unknown as AssistantModelView
}

/* ─── 写入类工具：自定义提供商走整表保存 ─────────────────────── */

async function readCustomProvider(id: string): Promise<CustomProviderSummary> {
  const data = await fetchCustomProviders()
  const providers = Array.isArray(data?.providers) ? data.providers : []
  const provider = providers.find(item => item?.id === id)
  if (!provider) throw new Error(t('该自定义提供商已不存在（可能已被删除），请刷新后重试'))
  return provider
}

async function saveCustomDraft(providerId: string, draft: ReturnType<typeof customProviderDraft>): Promise<void> {
  await saveCustomProviderModels(customProviderSavePayload(providerId, draft))
}

const MAPPING_ACTIONS = ['add', 'remove', 'enable', 'disable'] as const

const setModelEnabledTool: MobileAssistantTool = {
  id: 'set_model_enabled',
  label: t('启用 / 禁用模型'),
  kind: 'write',
  desc: '开启或关闭某几个模型在网关上的可用性（粒度是「提供商 × 模型」）。禁用后下游请求不再路由到它。一次可以改多个。内置家与自定义提供商（custom- 前缀）都支持。',
  params: {
    type: 'object',
    properties: {
      items: {
        type: 'array',
        description: '要改的模型列表',
        items: {
          type: 'object',
          properties: {
            provider: { type: 'string', description: '提供商 id' },
            id: { type: 'string', description: '模型 ID' },
            enabled: { type: 'boolean', description: 'true = 启用，false = 禁用' },
          },
          required: ['provider', 'id', 'enabled'],
        },
      },
    },
    required: ['items'],
  },
  plan: args => {
    const items = list(args.items)
    return {
      lead: t('将修改 {n} 个模型的启停状态：', { n: items.length }),
      table: {
        head: [t('提供商'), t('模型'), t('改成')],
        rows: items.map(item => [
          str(item.provider),
          str(item.id),
          bool(item.enabled) === false ? t('禁用') : t('启用'),
        ]),
      },
      note: t('改动立即生效；禁用后指向它的请求会落到下一个候选。'),
    }
  },
  run: async (args, context) => {
    const result = await runToolBatch(list(args.items), context, async item => {
      const provider = str(item.provider)
      const id = str(item.id)
      const enabled = bool(item.enabled)
      if (!provider || !id || enabled === undefined) throw new Error(t('参数不完整（需要 provider / id / enabled）'))
      if (isCustomProviderId(provider)) {
        const record = await readCustomProvider(provider)
        const draft = patchCustomModel(customProviderDraft(record), id, { enabled })
        await saveCustomDraft(provider, draft)
      } else {
        await setModelEnabled({ id, provider, enabled })
      }
      return `${enabled ? '启用' : '禁用'} ${provider}/${id}`
    }, t)
    return result
  },
}

const setModelMappingTool: MobileAssistantTool = {
  id: 'set_model_mapping',
  label: t('设置模型映射 ID'),
  kind: 'write',
  desc: '给模型新增、删除、启用或禁用映射名（对外名）。同一对外名可以在多个提供商各挂一条：下游用同一个名字请求，网关按账号优先级主备切换；也可以给不同家的同名模型各加前缀（如 ca/claude-sonnet-4.5）来精确指定某一家。原始 ID 的默认映射（alias 与 id 相同，list_models 中 isDefault=true）不可删除，需要关闭时请用 action="disable"，重新打开时用 action="enable"；其它已有映射也可用 enable / disable 切换开关。一次可以改多条（可同批新增前缀映射并禁用默认映射）。内置家与自定义提供商（custom- 前缀）都支持。',
  params: {
    type: 'object',
    properties: {
      items: {
        type: 'array',
        description: '要改的映射列表',
        items: {
          type: 'object',
          properties: {
            provider: { type: 'string', description: '提供商 id' },
            id: { type: 'string', description: '上游模型 ID' },
            alias: { type: 'string', description: '要新增 / 删除 / 启用 / 禁用的映射名（对外名）；开关默认无前缀映射时填与 id 相同的值' },
            action: {
              type: 'string',
              enum: [...MAPPING_ACTIONS],
              description: 'add = 新增映射，remove = 删除映射（默认映射不可删），enable = 启用已有映射或默认映射，disable = 禁用已有映射或默认映射',
            },
          },
          required: ['provider', 'id', 'alias', 'action'],
        },
      },
    },
    required: ['items'],
  },
  plan: args => {
    const items = list(args.items)
    let adds = 0
    let removes = 0
    let enables = 0
    let disables = 0
    for (const item of items) {
      const action = str(item.action)
      if (action === 'add') adds += 1
      else if (action === 'remove') removes += 1
      else if (action === 'enable') enables += 1
      else if (action === 'disable') disables += 1
    }
    const parts: string[] = []
    if (adds) parts.push(t('新增 {n} 条', { n: adds }))
    if (removes) parts.push(t('删除 {n} 条', { n: removes }))
    if (enables) parts.push(t('启用 {n} 条', { n: enables }))
    if (disables) parts.push(t('禁用 {n} 条', { n: disables }))
    const actionLabel = (action: string) => {
      if (action === 'add') return t('新增')
      if (action === 'remove') return t('删除')
      if (action === 'enable') return t('启用')
      if (action === 'disable') return t('禁用')
      return action || '—'
    }
    return {
      lead: t('将改动 {n} 条映射（{parts}）：', { n: items.length, parts: parts.join('、') || '—' }),
      table: {
        head: [t('提供商'), t('上游模型'), t('操作'), t('映射名')],
        rows: items.map(item => [
          str(item.provider),
          str(item.id),
          actionLabel(str(item.action)),
          str(item.alias),
        ]),
      },
      note: t('只改映射配置与启停状态，不动上游模型 ID；映射立即生效（新对话即可用）。'),
    }
  },
  run: async (args, context) => {
    const result = await runToolBatch(list(args.items), context, async item => {
      const provider = str(item.provider)
      const id = str(item.id)
      const alias = str(item.alias, 128)
      const action = str(item.action)
      if (!provider || !id || !alias || !(MAPPING_ACTIONS as readonly string[]).includes(action)) {
        throw new Error(t('参数不完整（需要 provider / id / alias / action）'))
      }
      const custom = isCustomProviderId(provider)
      if (action === 'enable' || action === 'disable') {
        const enabled = action === 'enable'
        if (custom) {
          const record = await readCustomProvider(provider)
          const draft = setCustomBinding(customProviderDraft(record), alias, id, { enabled, create: false })
          await saveCustomDraft(provider, draft)
        } else {
          await saveModelMapping({ alias, target: id, provider, enabled, create: false })
        }
        return `${enabled ? '启用' : '禁用'} ${alias} → ${provider}/${id}`
      }
      if (custom) {
        const record = await readCustomProvider(provider)
        const base = customProviderDraft(record)
        const draft = action === 'remove'
          ? removeCustomMapping(base, alias, id)
          : setCustomBinding(base, alias, id, { enabled: true })
        await saveCustomDraft(provider, draft)
      } else if (action === 'remove') {
        await removeModelMapping({ alias, target: id, provider })
      } else {
        await saveModelMapping({ alias, target: id, provider, enabled: true, create: true })
      }
      return `${action === 'remove' ? '删除' : '新增'} ${alias} → ${provider}/${id}`
    }, t)
    return result
  },
}

const CAPABILITY_LABELS: Record<string, string> = {
  maxInputTokens: t('上下文窗口'),
  maxOutputTokens: t('最大输出 Token'),
  supportsToolCall: t('工具调用'),
  supportsImages: t('图片识别'),
  supportsVideo: t('视频识别'),
  supportsReasoning: t('深度推理'),
}

const setModelCapabilityTool: MobileAssistantTool = {
  id: 'set_model_capability',
  label: t('修改模型能力'),
  kind: 'write',
  desc: '修改某个模型对下游声明的能力位：上下文窗口、最大输出 Token、工具调用 / 图片 / 视频 / 深度推理四个布尔位。只传要改的键；布尔位给 null 表示恢复上游原值（自定义提供商没有「上游原值」，给 null 等于清除这一项）。内置家与自定义提供商（custom- 前缀）都支持。',
  params: {
    type: 'object',
    properties: {
      provider: { type: 'string', description: '提供商 id' },
      id: { type: 'string', description: '模型 ID' },
      capabilities: {
        type: 'object',
        description: '要改的能力位（只写要改的键）',
        properties: {
          maxInputTokens: { type: ['number', 'null'], description: '上下文窗口（token 数）' },
          maxOutputTokens: { type: ['number', 'null'], description: '最大输出 token 数' },
          supportsToolCall: { type: ['boolean', 'null'], description: '是否支持工具调用；null = 恢复上游原值' },
          supportsImages: { type: ['boolean', 'null'], description: '是否支持图片识别；null = 恢复上游原值' },
          supportsVideo: { type: ['boolean', 'null'], description: '是否支持视频识别；null = 恢复上游原值' },
          supportsReasoning: { type: ['boolean', 'null'], description: '是否支持深度推理；null = 恢复上游原值' },
        },
      },
    },
    required: ['provider', 'id', 'capabilities'],
  },
  plan: args => {
    const caps = (args.capabilities && typeof args.capabilities === 'object' ? args.capabilities : {}) as Record<string, unknown>
    const keys = CAPABILITY_KEYS.filter(key => key in caps)
    return {
      lead: t('将修改 {model} 的 {n} 项能力：', { model: `${str(args.provider)} / ${str(args.id)}`, n: keys.length }),
      table: {
        head: [t('能力'), t('改成')],
        rows: keys.map(key => {
          const value = caps[key]
          const text = value === null ? t('恢复上游原值') : typeof value === 'boolean' ? (value ? t('支持') : t('不支持')) : String(value)
          return [CAPABILITY_LABELS[key] || key, text]
        }),
      },
      note: t('能力位决定下游看到的声明（能不能贴图、能塞多少上下文），不改上游的真实行为。'),
    }
  },
  run: async (args, context) => {
    checkToolSignal(context)
    const provider = str(args.provider)
    const id = str(args.id)
    const raw = (args.capabilities && typeof args.capabilities === 'object' ? args.capabilities : {}) as Record<string, unknown>
    const caps: Record<string, number | boolean | null> = {}
    for (const key of CAPABILITY_KEYS) {
      if (!(key in raw)) continue
      const value = raw[key]
      if (value === null) { caps[key] = null; continue }
      if (key === 'maxInputTokens' || key === 'maxOutputTokens') {
        const n = num(value)
        if (n === undefined) throw new Error(t('{key} 需要数字', { key: CAPABILITY_LABELS[key] }))
        caps[key] = Math.round(n)
      } else {
        const b = bool(value)
        if (b === undefined) throw new Error(t('{key} 需要 true / false / null', { key: CAPABILITY_LABELS[key] }))
        caps[key] = b
      }
    }
    if (!provider || !id || !Object.keys(caps).length) throw new Error(t('参数不完整（需要 provider / id / capabilities）'))
    if (isCustomProviderId(provider)) {
      const record = await readCustomProvider(provider)
      const draft = patchCustomModel(customProviderDraft(record), id, { capabilities: caps })
      await saveCustomDraft(provider, draft)
    } else {
      await setModelCapabilities({ provider, id, capabilities: caps })
    }
    return {
      text: JSON.stringify({ ok: true, provider, id, capabilities: caps }),
      summary: t('已修改 {n} 项能力', { n: Object.keys(caps).length }),
    }
  },
}

const testModelTool: MobileAssistantTool = {
  id: 'test_model',
  label: t('发起模型测试'),
  kind: 'run',
  desc: '对某个模型发一次真实的对话请求，回报连通性、耗时与首字延迟。会消耗该账号的额度。回答「这个模型通不通 / 快不快」时用它。内置家与自定义提供商（custom- 前缀）都支持，模型名可以是模型 ID 或已登记的映射别名。',
  params: {
    type: 'object',
    properties: {
      provider: { type: 'string', description: '提供商 id' },
      id: { type: 'string', description: '模型 ID' },
      prompt: { type: 'string', description: '测试用的用户提示词；不填 = 默认一句问候（最小请求）' },
    },
    required: ['provider', 'id'],
  },
  plan: args => ({
    lead: t('将对 {model} 发起一次真实请求：', { model: `${str(args.provider)} / ${str(args.id)}` }),
    table: {
      head: [t('项'), t('值')],
      rows: [
        [t('提示词'), str(args.prompt) || t('（默认问候）')],
        [t('代价'), t('消耗该账号额度')],
      ],
    },
    note: t('这是真实的上游请求，与生产走同一条链路（会记账，报表排除）。'),
  }),
  run: async (args, context) => {
    checkToolSignal(context)
    if (!context?.apiKey) throw new Error(t('请先选择一把 API Key'))
    const testId = `asst_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
    const payload: { provider: string; model: string; test_id: string; prompt?: string } = {
      provider: str(args.provider),
      model: str(args.id),
      test_id: testId,
    }
    const prompt = str(args.prompt, 4000)
    if (prompt) payload.prompt = prompt
    const raw = await testModelOnline(payload, context.signal, { apiKey: context.apiKey }) as unknown as Record<string, unknown>
    const status = String(raw.status ?? '')
    const ok = raw.success === true || raw.ok === true
    const slim = {
      ok,
      status,
      error: raw.error ? safeText(raw.error, 3000) : null,
      reply: safeText(raw.reply ?? raw.content, 1500),
      duration_ms: raw.duration_ms ?? raw.durationMs ?? null,
      ttfb_ms: raw.ttfb_ms ?? raw.firstByteMs ?? raw.firstResponseMs ?? null,
      account: raw.account_name ?? raw.accountName ?? null,
    }
    return {
      text: JSON.stringify(slim),
      summary: ok ? t('连通 · {ms}ms', { ms: String(slim.duration_ms ?? '') }) : t('失败 · {status}', { status: status || '—' }),
    }
  },
}

/* ─── 账号顺序 / 启停工具 ───────────────────────────────────── */

async function readMobileAccounts(): Promise<Array<Record<string, unknown>>> {
  return accountsOf(await fetchAccounts(), t).accounts
}

function accountLabel(account: Record<string, unknown>): string {
  return accountName(account) || t('未命名账号')
}

const setProviderOrderTool: MobileAssistantTool = {
  id: 'set_provider_order', label: t('调整提供商顺位'), kind: 'write',
  desc: '调整某个提供商在账号全局队列里的**整组顺位**（第几组），决定路由时先试哪一家。这一家的所有账号会作为一整块移动。位置从 1 开始数。',
  params: {
    type: 'object',
    properties: {
      provider: { type: 'string', description: '提供商 id' },
      position: { type: 'number', description: '目标组顺位（1 = 最前）' },
    },
    required: ['provider', 'position'],
  },
  plan: args => ({
    lead: t('将把「{provider}」整组移到第 {position} 顺位：', {
      provider: str(args.provider) || t('（未指定）'), position: String(num(args.position) ?? '?'),
    }),
    note: t('队列是一次性整表提交（后端按新顺序重编优先级），移动会连带调整其它组的相对次序。'),
  }),
  run: async (args, context) => {
    checkToolSignal(context)
    const provider = str(args.provider).toLowerCase()
    const position = num(args.position)
    if (!provider || position === undefined) throw new Error(t('参数不完整（需要 provider / position）'))
    const accounts = await readMobileAccounts()
    const groups = providerGroups(accounts)
    const from = groups.findIndex(group => group.provider === provider)
    if (from < 0) throw new Error(t('没有找到提供商「{provider}」的账号', { provider }))
    const to = Math.max(0, Math.min(groups.length - 1, Math.round(position) - 1))
    const [moved] = groups.splice(from, 1)
    groups.splice(to, 0, moved)
    checkToolSignal(context)
    await reorderAccounts(groups.flatMap(group => group.ids))
    return {
      text: JSON.stringify({ ok: true, provider, from: from + 1, to: to + 1, moved: moved.ids.length }),
      summary: t('已移到第 {n} 顺位', { n: to + 1 }),
    }
  },
}

const setAccountOrderTool: MobileAssistantTool = {
  id: 'set_account_order', label: t('调整账号优先级'), kind: 'write',
  desc: '把某个账号移动到账号全局队列的第 N 顺位（1 = 最前）。位置决定主备与切换顺序：越靠前越先被使用。',
  params: {
    type: 'object',
    properties: {
      account: { type: 'string', description: '账号名或账号 id' },
      position: { type: 'number', description: '目标顺位（1 = 最前）' },
    },
    required: ['account', 'position'],
  },
  plan: args => ({
    lead: t('将把账号「{account}」移到第 {position} 顺位：', {
      account: str(args.account) || t('（未指定）'), position: String(num(args.position) ?? '?'),
    }),
    note: t('队列是一次性整表提交；位置越靠前，路由时越先被选中。'),
  }),
  run: async (args, context) => {
    checkToolSignal(context)
    const ref = str(args.account, 128)
    const position = num(args.position)
    if (!ref || position === undefined) throw new Error(t('参数不完整（需要 account / position）'))
    const accounts = await readMobileAccounts()
    const target = findAccount(accounts, ref, '', t)
    const id = str(target.id)
    const ids = accounts.map(row => str(row.id)).filter(Boolean)
    const from = ids.indexOf(id)
    if (from < 0) throw new Error(t('账号不在当前队列里'))
    ids.splice(from, 1)
    const to = Math.max(0, Math.min(ids.length, Math.round(position) - 1))
    ids.splice(to, 0, id)
    checkToolSignal(context)
    await reorderAccounts(ids)
    return {
      text: JSON.stringify({ ok: true, account: accountLabel(target), from: from + 1, to: to + 1 }),
      summary: t('已移到第 {n} 顺位', { n: to + 1 }),
    }
  },
}

const setAccountEnabledTool: MobileAssistantTool = {
  id: 'set_account_enabled', label: t('启用 / 禁用账号'), kind: 'write',
  desc: '开启或关闭某几个账号的转发资格。禁用只是把它移出队列（余额仍可查），但**如果某条线路只剩它**，禁用会直接断供。一次可以改多个。',
  params: {
    type: 'object',
    properties: {
      items: {
        type: 'array', description: '要改的账号列表',
        items: {
          type: 'object',
          properties: {
            account: { type: 'string', description: '账号名或账号 id' },
            enabled: { type: 'boolean', description: 'true = 启用，false = 禁用' },
          },
          required: ['account', 'enabled'],
        },
      },
    },
    required: ['items'],
  },
  plan: args => {
    const items = list(args.items)
    return {
      lead: t('将修改 {n} 个账号的启用状态（其中禁用 {k} 个）：', { n: items.length, k: items.filter(item => item.enabled === false).length }),
      table: {
        head: [t('账号'), t('改成')],
        rows: items.map(item => [str(item.account), item.enabled === false ? t('禁用') : t('启用')]),
      },
      note: t('禁用会把账号移出转发队列；若这条线路没有别的可用账号，请求会直接失败。'),
    }
  },
  run: async (args, context) => {
    checkToolSignal(context)
    const accounts = await readMobileAccounts()
    const result = await runToolBatch(list(args.items), context, async item => {
      if (typeof item.enabled !== 'boolean') throw new Error(t('参数不完整（需要 account / enabled）'))
      const target = findAccount(accounts, str(item.account, 128), '', t)
      await setAccountEnabled(str(target.id), item.enabled)
      return `${item.enabled ? '启用' : '禁用'} ${accountLabel(target)}`
    }, t)
    return result
  },
}

/* ─── 工具表（懒加载，避免模块初始化时过早取词典） ───────────── */

let cachedTools: MobileAssistantTool[] | null = null

export function getMobileAssistantTools(): MobileAssistantTool[] {
  if (cachedTools) return cachedTools
  const allowed = new Set(MOBILE_EXECUTABLE_TOOL_IDS)
  const readTools = createAssistantReadTools(readApi, t)
    .filter(tool => allowed.has(tool.id))
    .map(tool => tool as unknown as MobileAssistantTool)
  const readAttachment = createAttachmentReadTool(t) as unknown as MobileAssistantTool
  const listModels = createModelListTool(readModels, t) as unknown as MobileAssistantTool
  const listAccountBalance = createBalanceTool({
    accounts: () => fetchAccounts(),
    usageSnapshot: () => fetchUsageSnapshot(),
    refreshBalance: id => fetchAccountUsage(id),
  }, t) as unknown as MobileAssistantTool
  const imageTools = createAssistantImageTools(
    (path, body, signal, apiKey) => apiCall(path, { method: 'POST', body, signal, ...(apiKey ? { apiKey } : {}) }),
    t,
  ) as unknown as MobileAssistantTool[]
  const importAccount = createAccountImportTool({
    post: (path, body, signal) => apiCall(path, { method: 'POST', body, signal }),
  }, t) as unknown as MobileAssistantTool

  cachedTools = [
    ...readTools,
    readAttachment,
    listModels,
    listAccountBalance,
    setModelEnabledTool,
    setModelMappingTool,
    setModelCapabilityTool,
    testModelTool,
    ...imageTools,
    setProviderOrderTool,
    setAccountOrderTool,
    setAccountEnabledTool,
    importAccount,
  ]
  return cachedTools
}

export function mobileToolById(id: string): MobileAssistantTool | undefined {
  return getMobileAssistantTools().find(tool => tool.id === id)
}

/** 按设置里保存的勾选表组装 OpenAI tools 定义（过滤未勾选 / 手机不可执行项）。 */
export function mobileToolDefinitions(
  enabled: Record<string, boolean> | null | undefined,
): OpenAiToolDefinition[] {
  return buildToolDefinitions(getMobileAssistantTools(), enabled, MOBILE_EXECUTABLE_TOOL_IDS)
}

export function toolPlanFor(tool: MobileAssistantTool, args: Record<string, unknown>): ToolPlan {
  if (tool.plan) return tool.plan(args)
  const refreshing = tool.id === 'list_account_balance' && args.refresh === true
  return {
    lead: t('将执行 {label}。', { label: tool.label }),
    ...(refreshing ? { note: t('实时余额查询会请求上游，并可能触发已配置的自动禁用规则。') } : {}),
  }
}

export function toolDisplayArguments(tool: MobileAssistantTool | undefined, raw: string): string {
  const args = parseToolArguments(raw)
  const display = tool?.redactArgs ? tool.redactArgs(args) : args
  return Object.keys(display).length ? JSON.stringify(display, null, 2) : ''
}

export { parseToolArguments, errorText }
