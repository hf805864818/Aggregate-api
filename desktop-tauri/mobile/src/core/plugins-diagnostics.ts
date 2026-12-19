import { apiCall } from './client'
import { t } from './i18n'
import { normalizeBunRuntime, type ScriptOperation, type ScriptRuntimeState } from './plugins-bun-model'
import {
  pluginFailed,
  type PluginLoadStatus,
  type PluginPhase,
  type PluginProviderState,
  type PluginStartupSnapshot,
} from '../../../ui-shared/plugin-startup'

/**
 * 插件诊断信息与启动异常（手机端）。
 *
 * 数据来源都是真实接口：
 *   GET /api/plugins?scope=installed&icons=url →
 *     pluginsDir / target / protocol / scripts.runtime / scripts.operation /
 *     scripts.error / hostError / hiddenAccounts（服务端 `api/plugins_list.rs`）
 *   GET /api/plugins/startup → PluginStartupSnapshot（服务端 `plugin_host::startup::snapshot`）
 *
 * 本文件只做归一与展示文案，不新增服务端接口。启动快照同时挂在
 * `scope=installed` 响应的 `startup` 字段上，`fetchProviderCatalogSnapshot` 顺带解析它，
 * 省掉一次额外请求；`fetchPluginDiagnostics` 用于设置页「诊断信息」弹层独立拉取。
 */

type RawObject = Record<string, unknown>

function isObject(value: unknown): value is RawObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return ''
}

function flag(value: unknown): boolean {
  return value === true || value === 1 || value === 'true' || value === '1'
}

function count(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  const parsed = Number(text(value))
  return Number.isFinite(parsed) ? parsed : 0
}

function numberOrNull(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  return null
}

function stringOrNull(value: unknown): string | null {
  if (typeof value === 'string') return value
  return null
}

const PHASES: ReadonlySet<string> = new Set([
  'queued',
  'runtime',
  'starting',
  'loading',
  'waiting',
  'registering',
  'ready',
  'failed',
  'timeout',
  'blocked',
  'unsupported',
  'disabled',
  'unknown',
])

function normalizeStatus(raw: unknown): PluginLoadStatus | null {
  if (!isObject(raw)) return null
  const phase = text(raw.phase)
  if (!PHASES.has(phase)) return null
  const steps = Array.isArray(raw.steps)
    ? raw.steps
        .filter(isObject)
        .map(step => ({
          phase: (PHASES.has(text(step.phase)) ? text(step.phase) : 'unknown') as PluginPhase,
          durationMs: count(step.durationMs),
        }))
    : []
  return {
    phase: phase as PluginPhase,
    attempt: count(raw.attempt),
    startedAt: numberOrNull(raw.startedAt),
    updatedAt: count(raw.updatedAt),
    finishedAt: numberOrNull(raw.finishedAt),
    deadlineAt: numberOrNull(raw.deadlineAt),
    error: stringOrNull(raw.error),
    previousError: stringOrNull(raw.previousError),
    steps,
  }
}

/** 把 `/api/plugins/startup`（或 `scope=installed` 的 `startup` 字段）归一成快照。 */
export function normalizePluginStartup(raw: unknown): PluginStartupSnapshot | null {
  if (!isObject(raw) || typeof raw.bootId !== 'string' || !Array.isArray(raw.packs)) return null
  const packs: PluginStartupSnapshot['packs'] = []
  for (const entry of raw.packs) {
    if (!isObject(entry)) continue
    const id = text(entry.id)
    if (!id) continue
    const startup = normalizeStatus(entry.startup)
    if (!startup) continue
    packs.push({
      id,
      name: text(entry.name) || id,
      script: flag(entry.script),
      startup,
    })
  }
  const providers: Record<string, PluginProviderState> = {}
  if (isObject(raw.providers)) {
    for (const [key, value] of Object.entries(raw.providers)) {
      if (!isObject(value)) continue
      const id = text(value.id) || key
      if (!id) continue
      const startup = normalizeStatus(value.startup)
      if (!startup) continue
      providers[id] = {
        id,
        label: text(value.label) || id,
        packId: text(value.packId),
        packEnabled: flag(value.packEnabled),
        enabled: flag(value.enabled),
        available: flag(value.available),
        startup,
      }
    }
  }
  const scriptOperation = isObject(raw.scriptOperation)
    ? {
        active: flag(raw.scriptOperation.active),
        target: isObject(raw.scriptOperation.target)
          ? {
              id: text(raw.scriptOperation.target.id) || undefined,
            }
          : undefined,
        error: stringOrNull(raw.scriptOperation.error),
        updatedAt: numberOrNull(raw.scriptOperation.updatedAt) ?? undefined,
      }
    : undefined
  return {
    bootId: raw.bootId,
    revision: text(raw.revision),
    availabilityRevision: text(raw.availabilityRevision),
    pending: flag(raw.pending),
    booting: raw.booting === true ? true : undefined,
    packs,
    providers,
    error: stringOrNull(raw.error),
    scriptOperation,
    now: count(raw.now),
  }
}

/** 启动失败的插件（`failed` / `timeout`）摘要，供「启动异常」分区逐条展示与重试。 */
export type StartupFailure = {
  id: string
  name: string
  script: boolean
  phase: PluginPhase
  error: string
  updatedAt: number
}

export function startupFailures(snapshot: PluginStartupSnapshot | null | undefined): StartupFailure[] {
  if (!snapshot || !Array.isArray(snapshot.packs)) return []
  const failures: StartupFailure[] = []
  for (const pack of snapshot.packs) {
    if (!pack || !pluginFailed(pack.startup)) continue
    const status = pack.startup
    failures.push({
      id: pack.id,
      name: pack.name || pack.id,
      script: Boolean(pack.script),
      phase: status.phase,
      error: (status.error || status.previousError || '').trim(),
      updatedAt: status.updatedAt,
    })
  }
  return failures
}

/** `GET /api/plugins?scope=installed` 里与诊断相关的字段。 */
export type PluginDiagnostics = {
  pluginsDir: string
  target: string
  protocol: number
  scriptRuntime: ScriptRuntimeState | null
  scriptOperation: ScriptOperation | null
  scriptError: string
  hostError: string
  installedPacks: number
  installedScripts: number
}

function normalizeScriptOperation(raw: unknown): ScriptOperation | null {
  if (!isObject(raw)) return null
  const target = isObject(raw.target)
    ? {
        id: stringOrNull(raw.target.id),
        name: stringOrNull(raw.target.name),
        source: stringOrNull(raw.target.source),
        version: stringOrNull(raw.target.version),
        enabled: typeof raw.target.enabled === 'boolean' ? raw.target.enabled : null,
        provider: stringOrNull(raw.target.provider),
      }
    : null
  return {
    operationId: text(raw.operationId) || undefined,
    startedAt: count(raw.startedAt),
    active: flag(raw.active),
    action: text(raw.action) || undefined,
    stage: text(raw.stage) || undefined,
    message: text(raw.message) || undefined,
    error: stringOrNull(raw.error),
    target,
  }
}

export function normalizePluginDiagnostics(raw: unknown): PluginDiagnostics {
  const source = isObject(raw) ? raw : {}
  const scripts = isObject(source.scripts) ? source.scripts : {}
  const runtime = isObject(scripts.runtime) ? normalizeBunRuntime(scripts.runtime) : null
  const operation = normalizeScriptOperation(scripts.operation)
  const packs = Array.isArray(source.packs) ? source.packs : []
  const scriptPackages = Array.isArray(scripts.packages) ? scripts.packages : []
  return {
    pluginsDir: text(source.pluginsDir),
    target: text(source.target),
    protocol: count(source.protocol),
    scriptRuntime: runtime,
    scriptOperation: operation,
    scriptError: text(scripts.error) || text(scripts.hostError),
    hostError: text(source.hostError),
    installedPacks: packs.length,
    installedScripts: scriptPackages.length,
  }
}

export async function fetchPluginDiagnostics(signal?: AbortSignal): Promise<PluginDiagnostics> {
  const raw = await apiCall<unknown>('/api/plugins?scope=installed&icons=url', { signal, quiet: true })
  return normalizePluginDiagnostics(raw)
}

/**
 * `scope=installed` 的 `hiddenAccounts.providers` 里因插件缺失（未安装 / 旧插件停止支持）
 * 而隐藏的账号总数，供设置页「补全缺失插件（N 个账号缺失）」入口显示。
 */
export function countHiddenMissingAccounts(raw: unknown): number {
  const source = isObject(raw) ? raw : {}
  const hidden = isObject(source.hiddenAccounts) ? source.hiddenAccounts : {}
  const providers = Array.isArray(hidden.providers) ? hidden.providers : []
  let total = 0
  for (const item of providers) {
    if (!isObject(item)) continue
    const reason = text(item.reason)
    if (reason !== 'not_installed' && reason !== 'legacy_unsupported') continue
    total += count(item.count)
  }
  return total
}

/** 脚本运行时的可读摘要（engine / 版本 / 路径 / 错误）。 */
export function describeScriptRuntime(runtime: ScriptRuntimeState | null): string[] {
  if (!runtime) return []
  const lines: string[] = []
  const engine = runtime.engine || (runtime.installed ? 'bun' : '')
  if (engine) lines.push(`engine: ${engine}`)
  if (runtime.version) lines.push(`version: ${runtime.version}`)
  if (runtime.detectedVersion) lines.push(`detectedVersion: ${runtime.detectedVersion}`)
  if (runtime.path) lines.push(`path: ${runtime.path}`)
  else if (runtime.managedPath) lines.push(`path: ${runtime.managedPath}`)
  if (runtime.effectiveSource) lines.push(`source: ${runtime.effectiveSource}`)
  lines.push(`installed: ${runtime.installed ? 'true' : 'false'}`)
  if (runtime.error) lines.push(`error: ${runtime.error}`)
  return lines
}

/** 脚本操作状态一行摘要（供弹层与复制文本共用）。 */
export function describeScriptOperation(operation: ScriptOperation | null): string {
  if (!operation) return t('无')
  const active = operation.active === true
  const parts: string[] = []
  if (operation.action) parts.push(operation.action)
  if (operation.stage) parts.push(operation.stage)
  if (operation.target?.name) parts.push(operation.target.name)
  if (operation.target?.provider) parts.push(operation.target.provider)
  const head = parts.length > 0 ? parts.join(' / ') : '—'
  const state = active ? t('进行中') : t('空闲')
  return operation.error
    ? t('{state} · {head} · 错误：{error}', { state, head, error: operation.error })
    : t('{state} · {head}', { state, head })
}

/** 「复制诊断信息」写进剪贴板的纯文本。 */
export function formatPluginDiagnosticsText(diagnostics: PluginDiagnostics): string {
  const lines = [
    t('插件目录: {path}', { path: diagnostics.pluginsDir || '—' }),
    t('当前平台: {target}', { target: diagnostics.target || '—' }),
    t('协议版本: {protocol}', { protocol: diagnostics.protocol || '—' }),
    t('已装插件: {packs}（脚本插件 {scripts}）', {
      packs: diagnostics.installedPacks,
      scripts: diagnostics.installedScripts,
    }),
    t('脚本运行时: {runtime}', {
      runtime: describeScriptRuntime(diagnostics.scriptRuntime).join(' · ') || '—',
    }),
    t('脚本操作状态: {state}', { state: describeScriptOperation(diagnostics.scriptOperation) }),
  ]
  if (diagnostics.scriptError) lines.push(t('脚本错误: {error}', { error: diagnostics.scriptError }))
  if (diagnostics.hostError) lines.push(t('宿主错误: {error}', { error: diagnostics.hostError }))
  return lines.join('\n')
}
