import {
  serializeTaskPluginFile,
  templateLoginCheckin,
  templateWebWatch,
  TASK_TIMEZONES,
} from '../../../ui-shared/task-plugins-types'
import type {
  TaskActionDef,
  TaskFieldDef,
  TaskPlugin,
  TaskPluginStoreItem,
  TaskStatusFieldDef,
} from '../../../ui-shared/task-plugins-types'

/**
 * 脚本任务编写（G-08 / S-71）的纯逻辑：草稿类型、序列化/解析、校验、
 * 官方商店安装判定与请求体构造。全部无副作用，供编辑器与 node --test 复用。
 *
 * 单文件格式以 ui-shared `task-plugins-types` 的 serializer/parser 为准，
 * 这里只做移动端的简化表单映射，不另起一套格式。
 */

export type TaskScriptTemplateId = 'login' | 'watch'

export type TaskScriptDraft = {
  id: string
  name: string
  version: string
  description: string
  icon: string
  defaultCron: string
  defaultTimezone: string
  defaultTimeout: number
  domainsText: string
  declaresNotify: boolean
  declaresCaptcha: boolean
  fields: TaskFieldDef[]
  actions: TaskActionDef[]
  statusFields: TaskStatusFieldDef[]
  scriptBody: string
}

export type ScriptDraftError =
  | { field: 'id' | 'name' | 'version' | 'cron' | 'timezone' | 'timeout' | 'script' | 'counts' }
  | { field: 'domains'; value: string }
  | { field: 'fields'; index: number; reason: 'key' | 'duplicate' | 'label' | 'options' }
  | { field: 'actions'; index: number; reason: 'id' | 'duplicate' | 'label' }
  | { field: 'statusFields'; index: number; reason: 'key' | 'duplicate' | 'label' }

export type TaskScriptValidation = {
  valid: boolean
  errors: ScriptDraftError[]
  domains: string[]
}

const RESERVED_KEYS = new Set(['__proto__', 'prototype', 'constructor', 'signal'])
const MAX_FIELDS = 64
const MAX_ACTIONS = 16
const MAX_STATUS_FIELDS = 16
const MAX_DOMAINS = 32
const MAX_SCRIPT_BYTES = 256 * 1024

export const DEFAULT_SCRIPT_BODY = `export async function onSchedule(ctx) {
  ctx.log('task started');
  return { message: 'done', level: 'success' };
}
`

export const SCRIPT_FIELD_TYPES: ReadonlyArray<TaskFieldDef['type']> = [
  'text',
  'password',
  'textarea',
  'number',
  'switch',
  'select',
  'segmented',
  'multiselect',
]

export function validPluginId(id: string): boolean {
  return /^[a-z][a-z0-9-]{0,63}$/.test(id.trim())
}

export function validFieldKey(key: string): boolean {
  const trimmed = key.trim()
  return trimmed.length > 0
    && trimmed.length <= 64
    && !RESERVED_KEYS.has(trimmed)
    && /^[A-Za-z_][A-Za-z0-9_-]*$/.test(trimmed)
}

export function validCronExpression(expr: string): boolean {
  const parts = expr.trim().split(/\s+/).filter(Boolean)
  if (parts.length !== 5) return false
  return parts.every(part => /^[0-9*/,\-]+$/.test(part))
}

export function normalizeDomain(raw: string): { ok: true; domain: string } | { ok: false } {
  let text = raw.trim().toLowerCase()
  if (!text) return { ok: false }
  if (text === '*') return { ok: true, domain: '*' }
  if (text.startsWith('https://')) text = text.slice('https://'.length)
  else if (text.startsWith('http://')) text = text.slice('http://'.length)
  const slash = text.indexOf('/')
  if (slash >= 0) text = text.slice(0, slash)
  const colon = text.indexOf(':')
  if (colon >= 0) text = text.slice(0, colon)
  const wildcard = text.startsWith('*.')
  const host = wildcard ? text.slice(2) : text
  if (
    !host
    || !host.includes('.')
    || host.length > 253
    || host === 'localhost'
    || host.endsWith('.local')
    || !/^[a-z0-9.-]+$/.test(host)
  ) {
    return { ok: false }
  }
  return { ok: true, domain: text }
}

export function parseDomainsText(text: string): { domains: string[]; invalid: string[] } {
  const domains: string[] = []
  const invalid: string[] = []
  const tokens = text.split(/[\s,;]+/).map(item => item.trim()).filter(Boolean)
  for (const token of tokens) {
    const normalized = normalizeDomain(token)
    if (!normalized.ok) {
      invalid.push(token)
      continue
    }
    if (!domains.includes(normalized.domain)) domains.push(normalized.domain)
  }
  return { domains, invalid }
}

function cloneField(field: TaskFieldDef): TaskFieldDef {
  return {
    ...field,
    options: field.options ? field.options.map(option => ({ ...option })) : undefined,
  }
}

function cloneAction(action: TaskActionDef): TaskActionDef {
  return { ...action }
}

export function draftFromPlugin(plugin: TaskPlugin): TaskScriptDraft {
  return {
    id: plugin.id,
    name: plugin.name,
    version: plugin.version || '0.1.0',
    description: plugin.description || '',
    icon: plugin.icon || '',
    defaultCron: plugin.defaultCron || '0 9 * * *',
    defaultTimezone: plugin.defaultTimezone || 'Asia/Shanghai',
    defaultTimeout: Number(plugin.defaultTimeout) || 30,
    domainsText: (plugin.domains || []).join('\n'),
    declaresNotify: Boolean(plugin.declaresNotify),
    declaresCaptcha: Boolean(plugin.declaresCaptcha),
    fields: (plugin.fields || []).map(cloneField),
    actions: (plugin.actions || []).map(cloneAction),
    statusFields: (plugin.statusFields || []).map(item => ({ ...item })),
    scriptBody: plugin.scriptBody || '',
  }
}

export function templateScriptDraft(template: TaskScriptTemplateId, id?: string): TaskScriptDraft {
  const base = template === 'watch' ? templateWebWatch() : templateLoginCheckin()
  if (id) base.id = id
  return draftFromPlugin(base)
}

export function createEmptyScriptDraft(seed: {
  id: string
  name: string
  description?: string
  scriptBody?: string
}): TaskScriptDraft {
  return {
    id: seed.id,
    name: seed.name,
    version: '0.1.0',
    description: seed.description || '',
    icon: '',
    defaultCron: '0 9 * * *',
    defaultTimezone: 'Asia/Shanghai',
    defaultTimeout: 30,
    domainsText: '',
    declaresNotify: false,
    declaresCaptcha: false,
    fields: [],
    actions: [],
    statusFields: [],
    scriptBody: seed.scriptBody ?? DEFAULT_SCRIPT_BODY,
  }
}

export function draftToPlugin(draft: TaskScriptDraft): TaskPlugin {
  const { domains } = parseDomainsText(draft.domainsText)
  const timeout = Number(draft.defaultTimeout)
  return {
    id: draft.id.trim().toLowerCase(),
    name: draft.name.trim(),
    description: draft.description.trim(),
    version: draft.version.trim() || '0.1.0',
    source: 'local',
    sourceInfo: null,
    signed: false,
    enabled: true,
    icon: draft.icon.trim(),
    defaultCron: draft.defaultCron.trim().replace(/\s+/g, ' '),
    defaultTimezone: draft.defaultTimezone.trim() || 'Asia/Shanghai',
    defaultTimeout: Number.isFinite(timeout) ? timeout : 30,
    domains,
    declaresNotify: draft.declaresNotify,
    notifyAllowed: true,
    declaresCaptcha: draft.declaresCaptcha,
    captchaAllowed: true,
    fields: draft.fields.map(cloneField),
    actions: draft.actions.map(cloneAction),
    statusFields: draft.statusFields.map(item => ({ ...item })),
    scriptBody: draft.scriptBody,
    createdAt: 0,
    updatedAt: 0,
  }
}

export function serializeScriptDraft(draft: TaskScriptDraft): string {
  return serializeTaskPluginFile(draftToPlugin(draft))
}

export function parseScriptDraftText(
  raw: string,
  fallback: TaskScriptDraft,
): { draft: TaskScriptDraft; error?: 'missing_header' | 'invalid_header'; detail?: string } {
  const marker = raw.match(/\/\*\s*@agent2api-task-plugin\s*/)
  if (!marker || marker.index === undefined) {
    return { draft: fallback, error: 'missing_header' }
  }
  const rest = raw.slice(marker.index + marker[0].length)
  // 头部的结束符独占一行；不能直接匹配 `*/`，因为 `"*/30 * * * *"` 这类
  // cron 表达式本身就含有 `*/`，非贪婪匹配会提前截断 JSON（ui-shared 的
  // 本地解析器在这里会误报，移动端按行首 `*/` 收口）。
  const close = rest.match(/\r?\n[ \t]*\*\//)
  if (!close || close.index === undefined) {
    return { draft: fallback, error: 'invalid_header', detail: 'missing closing marker' }
  }
  const jsonText = rest.slice(0, close.index).trim()
  const body = rest.slice(close.index + close[0].length).trimStart()
  let meta: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(jsonText)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { draft: fallback, error: 'invalid_header', detail: 'header is not an object' }
    }
    meta = parsed as Record<string, unknown>
  } catch (cause) {
    return {
      draft: fallback,
      error: 'invalid_header',
      detail: cause instanceof Error ? cause.message : String(cause),
    }
  }
  const perms = (meta.permissions && typeof meta.permissions === 'object'
    ? meta.permissions
    : {}) as Record<string, unknown>
  const base = draftToPlugin(fallback)
  const plugin: TaskPlugin = {
    ...base,
    id: typeof meta.id === 'string' && meta.id.trim() ? meta.id.trim().toLowerCase() : base.id,
    name: typeof meta.name === 'string' && meta.name.trim() ? meta.name.trim() : base.name,
    version: typeof meta.version === 'string' && meta.version.trim() ? meta.version.trim() : base.version,
    description: typeof meta.description === 'string' ? meta.description : base.description,
    icon: typeof meta.icon === 'string' ? meta.icon : base.icon,
    defaultCron: typeof meta.defaultCron === 'string' ? meta.defaultCron : base.defaultCron,
    defaultTimezone: typeof meta.defaultTimezone === 'string' ? meta.defaultTimezone : base.defaultTimezone,
    defaultTimeout: typeof meta.defaultTimeout === 'number' ? meta.defaultTimeout : base.defaultTimeout,
    domains: Array.isArray(perms.domains)
      ? perms.domains.filter((item): item is string => typeof item === 'string')
      : base.domains,
    declaresNotify: typeof perms.notify === 'boolean' ? perms.notify : base.declaresNotify,
    declaresCaptcha: typeof perms.captcha === 'boolean' ? perms.captcha : Boolean(base.declaresCaptcha),
    fields: Array.isArray(meta.fields) ? (meta.fields as TaskFieldDef[]) : base.fields,
    actions: Array.isArray(meta.actions) ? (meta.actions as TaskActionDef[]) : base.actions,
    statusFields: Array.isArray(meta.statusFields)
      ? (meta.statusFields as TaskStatusFieldDef[])
      : base.statusFields,
    scriptBody: body,
  }
  return { draft: draftFromPlugin(plugin) }
}

function utf8Length(text: string): number {
  return new TextEncoder().encode(text).length
}

export function validateScriptDraft(draft: TaskScriptDraft): TaskScriptValidation {
  const errors: ScriptDraftError[] = []
  const id = draft.id.trim()
  if (!validPluginId(id)) errors.push({ field: 'id' })
  if (!draft.name.trim() || draft.name.trim().length > 100) errors.push({ field: 'name' })
  const version = draft.version.trim()
  if (!version || version.length > 40) errors.push({ field: 'version' })
  if (!validCronExpression(draft.defaultCron)) errors.push({ field: 'cron' })
  const tz = draft.defaultTimezone.trim()
  if (!tz || (!TASK_TIMEZONES.includes(tz) && !/^[A-Za-z_+-]+(?:\/[A-Za-z0-9_+-]+)+$/.test(tz))) {
    errors.push({ field: 'timezone' })
  }
  const timeout = Number(draft.defaultTimeout)
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > 300) errors.push({ field: 'timeout' })
  const parsedDomains = parseDomainsText(draft.domainsText)
  for (const value of parsedDomains.invalid) errors.push({ field: 'domains', value })
  if (parsedDomains.domains.length > MAX_DOMAINS) errors.push({ field: 'counts' })

  if (draft.fields.length > MAX_FIELDS) errors.push({ field: 'counts' })
  const fieldKeys = new Set<string>()
  draft.fields.forEach((field, index) => {
    const key = field.key.trim()
    if (!validFieldKey(key)) {
      errors.push({ field: 'fields', index, reason: 'key' })
    } else if (fieldKeys.has(key)) {
      errors.push({ field: 'fields', index, reason: 'duplicate' })
    }
    fieldKeys.add(key)
    if (!field.label.trim()) errors.push({ field: 'fields', index, reason: 'label' })
    if (field.type === 'select' || field.type === 'segmented' || field.type === 'multiselect') {
      const options = field.options || []
      const values = new Set<string>()
      let optionsOk = options.length > 0
      for (const option of options) {
        const value = option.value.trim()
        if (!value || values.has(value)) {
          optionsOk = false
          break
        }
        values.add(value)
      }
      if (!optionsOk) errors.push({ field: 'fields', index, reason: 'options' })
    }
  })

  if (draft.actions.length > MAX_ACTIONS) errors.push({ field: 'counts' })
  const actionIds = new Set<string>()
  draft.actions.forEach((action, index) => {
    const actionId = action.id.trim()
    if (!validFieldKey(actionId)) {
      errors.push({ field: 'actions', index, reason: 'id' })
    } else if (actionIds.has(actionId)) {
      errors.push({ field: 'actions', index, reason: 'duplicate' })
    }
    actionIds.add(actionId)
    if (!action.label.trim()) errors.push({ field: 'actions', index, reason: 'label' })
  })

  if (draft.statusFields.length > MAX_STATUS_FIELDS) errors.push({ field: 'counts' })
  const statusKeys = new Set<string>()
  draft.statusFields.forEach((item, index) => {
    const key = item.key.trim()
    if (!validFieldKey(key)) {
      errors.push({ field: 'statusFields', index, reason: 'key' })
    } else if (statusKeys.has(key)) {
      errors.push({ field: 'statusFields', index, reason: 'duplicate' })
    }
    statusKeys.add(key)
    if (!item.label.trim()) errors.push({ field: 'statusFields', index, reason: 'label' })
  })

  const script = draft.scriptBody
  if (!script.trim() || utf8Length(script) > MAX_SCRIPT_BYTES) errors.push({ field: 'script' })

  return { valid: errors.length === 0, errors, domains: parsedDomains.domains }
}

export function scriptDraftSummary(draft: TaskScriptDraft): {
  fields: number
  actions: number
  statusFields: number
  domains: number
  scriptBytes: number
} {
  return {
    fields: draft.fields.length,
    actions: draft.actions.length,
    statusFields: draft.statusFields.length,
    domains: parseDomainsText(draft.domainsText).domains.length,
    scriptBytes: utf8Length(draft.scriptBody),
  }
}

export function buildTaskPluginImportBody(rawScript: string): { rawScript: string } {
  return { rawScript }
}

export function buildTaskStoreInstallBody(id: string): { id: string } {
  return { id: id.trim() }
}

export type TaskStoreItemState = 'installed' | 'updatable' | 'installable'

export function taskStoreItemState(item: Pick<TaskPluginStoreItem, 'installed' | 'updatable'>): TaskStoreItemState {
  if (item.installed && item.updatable) return 'updatable'
  if (item.installed) return 'installed'
  return 'installable'
}

export function filterTaskStoreItems(
  items: ReadonlyArray<TaskPluginStoreItem>,
  keyword: string,
): TaskPluginStoreItem[] {
  const q = keyword.trim().toLowerCase()
  if (!q) return [...items]
  return items.filter(item =>
    `${item.name} ${item.description || ''} ${item.id}`.toLowerCase().includes(q),
  )
}

export function filterTaskPlugins(plugins: ReadonlyArray<TaskPlugin>, keyword: string): TaskPlugin[] {
  const q = keyword.trim().toLowerCase()
  if (!q) return [...plugins]
  return plugins.filter(plugin =>
    `${plugin.name} ${plugin.description || ''} ${plugin.id}`.toLowerCase().includes(q),
  )
}

export function newLocalPluginId(prefix = 'my-task', stamp = Date.now()): string {
  const tail = Math.abs(Math.trunc(stamp)).toString(36).slice(-5)
  return `${prefix}-${tail}`
}
