/**
 * Bun 运行环境（脚本插件宿主的 Bun）纯逻辑：类型、归一、徽标与输入校验。
 *
 * 服务端契约（`api/plugins.rs` + `core/plugin_host/script/bun.rs`）：
 *   GET  /api/plugins/scripts/runtime      → ScriptRuntimeState
 *   POST /api/plugins/scripts/runtime/test → { ok, mode, installed, path, version, message? }
 *   POST /api/plugins/scripts/runtime      → { saved, reloaded, overriddenByEnv, operation?, runtime? }
 *
 * 手机端不提供本机文件选择器（手动路径是**网关机**上的路径），其余与桌面
 * `plugins-bun-runtime-pane.tsx` 同口径。
 */

export type ScriptBunMode = 'managed' | 'system' | 'custom'
export type ScriptBunEffectiveSource = 'env' | ScriptBunMode
/**
 * 脚本插件运行方式（服务端 `script/bun.rs::snapshot()["engine"]`）：
 *   - 'bun'    ：桌面 / headless / Android，托管或外置 Bun 子进程；
 *   - 'qjs'    ：iOS 本机内嵌网关（A2A-BUN-IOS-FIX）—— iOS 沙盒禁止 fork/exec 外部可执行文件、
 *                也没有 aarch64-apple-ios 的 Bun，改用进程内 QuickJS-NG（rquickjs，同任务插件沙箱）
 *                跑脚本宿主 `host/main.mjs`；
 *   - 'unavailable'：两者都没有（理论上只在异常目标上出现）。
 * 旧服务端没有这个字段 → `normalizeBunRuntime` 返回 undefined，界面按 Bun 原口径走。
 */
export type ScriptBunEngine = 'bun' | 'qjs' | 'unavailable'

export type ScriptRuntimeState = {
  version: string
  detectedVersion?: string
  minVersion?: string
  managedVersion?: string
  mode?: ScriptBunMode
  customPath?: string
  effectiveSource?: ScriptBunEffectiveSource
  envVar?: string
  envPath?: string
  detectedSystemPath?: string
  installed: boolean
  managedInstalled?: boolean
  managedPath?: string
  path?: string
  downloaded?: boolean
  activePath?: string
  activeRunning?: boolean
  error?: string | null
  /** 见 `ScriptBunEngine`。旧服务端无此字段。 */
  engine?: ScriptBunEngine
  /** 服务端给界面的一句话说明（例如 iOS 用内置 QuickJS、无需下载 Bun）。 */
  engineLabel?: string
}

export type ScriptOperation = {
  operationId?: string
  startedAt?: number
  active?: boolean
  action?: string
  stage?: string
  message?: string
  error?: string | null
  target?: {
    id?: string | null
    name?: string | null
    source?: string | null
    version?: string | null
    enabled?: boolean | null
    provider?: string | null
  } | null
}

export type BunRuntimeTestResult = {
  ok?: boolean
  mode?: ScriptBunMode
  installed?: boolean
  path?: string
  version?: string
  message?: string
}

export type BunRuntimeSaveResult = {
  saved?: boolean
  reloaded?: boolean
  overriddenByEnv?: boolean
  operation?: ScriptOperation
  runtime?: ScriptRuntimeState
}

type Translate = (key: string, params?: Record<string, string | number>) => string

type RawObject = Record<string, unknown>

function isObject(value: unknown): value is RawObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return ''
}

function normalizeMode(value: unknown): ScriptBunMode | undefined {
  return value === 'managed' || value === 'system' || value === 'custom' ? value : undefined
}

function normalizeSource(value: unknown, mode: ScriptBunMode | undefined): ScriptBunEffectiveSource | undefined {
  if (value === 'env') return 'env'
  return normalizeMode(value) ?? undefined
}

function normalizeEngine(value: unknown): ScriptBunEngine | undefined {
  return value === 'bun' || value === 'qjs' || value === 'unavailable' ? value : undefined
}

/** 容错归一：缺字段按「未安装 / 托管模式 / 空错误」处理，不因旧服务端字段缺失崩掉。 */
export function normalizeBunRuntime(raw: unknown): ScriptRuntimeState {
  const source = isObject(raw) ? raw : {}
  const mode = normalizeMode(source.mode)
  const errorRaw = source.error
  return {
    version: text(source.version),
    detectedVersion: text(source.detectedVersion) || undefined,
    minVersion: text(source.minVersion) || undefined,
    managedVersion: text(source.managedVersion) || undefined,
    mode,
    customPath: text(source.customPath),
    effectiveSource: normalizeSource(source.effectiveSource, mode),
    envVar: text(source.envVar) || undefined,
    envPath: text(source.envPath) || undefined,
    detectedSystemPath: text(source.detectedSystemPath) || undefined,
    installed: source.installed === true,
    managedInstalled: source.managedInstalled === true,
    managedPath: text(source.managedPath) || undefined,
    path: text(source.path) || undefined,
    downloaded: source.downloaded === true,
    activePath: text(source.activePath) || undefined,
    activeRunning: source.activeRunning === true,
    error: typeof errorRaw === 'string' && errorRaw.trim() ? errorRaw.trim() : null,
    engine: normalizeEngine(source.engine),
    engineLabel: text(source.engineLabel) || undefined,
  }
}

/** 该运行时状态是否表示「脚本插件由网关内置引擎执行、不依赖 Bun 可执行文件」。 */
export function isEmbeddedScriptEngine(runtime: ScriptRuntimeState | null | undefined): boolean {
  return runtime?.engine === 'qjs'
}

/** 该运行时状态是否表示「当前平台根本没有可用的脚本插件运行环境」。 */
export function isScriptRuntimeUnavailable(runtime: ScriptRuntimeState | null | undefined): boolean {
  return runtime?.engine === 'unavailable'
}

/** 运行来源文案：环境变量 / 系统已安装 / 手动指定路径 / 软件托管。 */
export function bunSourceLabel(source: ScriptRuntimeState['effectiveSource'], t: Translate): string {
  if (source === 'env') return t('环境变量')
  if (source === 'system') return t('系统已安装')
  if (source === 'custom') return t('手动指定路径')
  return t('软件托管')
}

/** 与 `ui-shared/plugins.ts::formatBunRuntimeBadge` 同一口径的徽标文案。 */
export function formatBunRuntimeBadge(runtime: ScriptRuntimeState | null, t: Translate): string {
  if (!runtime) return 'Bun'
  if (runtime.engine === 'qjs') {
    return runtime.engineLabel?.trim() || t('内置脚本引擎 · QuickJS')
  }
  if (runtime.engine === 'unavailable') {
    return runtime.engineLabel?.trim() || t('脚本插件运行环境不可用')
  }
  const source = runtime.effectiveSource || 'managed'
  const detected = runtime.detectedVersion?.trim()
  if (source === 'env') {
    return detected ? `Bun ${detected} · ${t('环境变量')}` : `Bun · ${t('环境变量')}`
  }
  if (source === 'system') {
    if (!runtime.installed) return `Bun · ${t('系统未检测到')}`
    return detected ? `Bun ${detected} · ${t('系统已安装')}` : `Bun · ${t('系统已安装')}`
  }
  if (source === 'custom') {
    if (!runtime.installed) return `Bun · ${t('路径无效')}`
    return detected ? `Bun ${detected} · ${t('自定义路径')}` : `Bun · ${t('自定义路径')}`
  }
  return `Bun ${runtime.version || '—'} · ${runtime.installed ? t('已下载') : t('按需下载')}`
}

/** 保存按钮是否应该点亮：模式/路径变了，或当前运行时有错误 / 未安装。 */
export function bunRuntimeDirty(runtime: ScriptRuntimeState | null, mode: ScriptBunMode, customPath: string): boolean {
  if (!runtime) return false
  if (mode !== (runtime.mode || 'managed')) return true
  if (mode === 'custom' && customPath.trim() !== (runtime.customPath || '')) return true
  return false
}

export function bunRuntimeSaveEnabled(
  runtime: ScriptRuntimeState | null,
  mode: ScriptBunMode,
  customPath: string,
): boolean {
  if (!runtime) return false
  return bunRuntimeDirty(runtime, mode, customPath) || Boolean(runtime.error) || !runtime.installed
}

/** 手动路径非空校验（真正路径合法性由服务端 `validate_custom_path_syntax` 判）。 */
export function validateBunCustomPath(mode: ScriptBunMode, customPath: string): { ok: true } | { ok: false; reason: 'empty' } {
  if (mode === 'custom' && !customPath.trim()) return { ok: false, reason: 'empty' }
  return { ok: true }
}

/** 接口 404 / not found → 旧服务端不支持自定义 Bun 运行环境。 */
export function isBunRuntimeUnsupported(error: unknown): boolean {
  if (isObject(error) && error.status === 404) return true
  const message = error instanceof Error ? error.message : String(error ?? '')
  return /(^|\D)404(\D|$)|not found/i.test(message)
}

/** 轮询脚本操作时判断「是不是同一件事」：优先 operationId，其次 startedAt，最后按动作与目标。 */
export function sameScriptOperation(initial: ScriptOperation, next: ScriptOperation): boolean {
  if (initial.operationId) return next.operationId === initial.operationId
  if (initial.startedAt) return next.startedAt === initial.startedAt
  return (
    next.action === initial.action &&
    (next.target?.source ?? '') === (initial.target?.source ?? '') &&
    (next.target?.id ?? '') === (initial.target?.id ?? '')
  )
}

/**
 * 轮询 `/api/plugins?scope=installed&icons=url` 里的 `scripts.operation`，
 * 直到切换 Bun 运行环境的后台任务结束。与桌面 `waitScriptOperation` 同语义，
 * 但只取一个字段，不把整份已装清单带进手机内存。
 */
export async function waitBunRuntimeSwitch(
  initial: ScriptOperation,
  request: (signal?: AbortSignal) => Promise<ScriptOperation | null>,
  options: { signal?: AbortSignal; intervalMs?: number; timeoutMs?: number } = {},
): Promise<{ state: 'done' | 'failed' | 'timeout' | 'unknown'; operation: ScriptOperation }> {
  const interval = options.intervalMs ?? 1000
  const deadline = Date.now() + (options.timeoutMs ?? 120_000)
  let operation = initial
  const sleep = () => new Promise(resolve => setTimeout(resolve, interval))
  while (operation.active !== false) {
    if (options.signal?.aborted) throw new DOMException('请求已取消', 'AbortError')
    if (Date.now() >= deadline) return { state: 'timeout', operation }
    await sleep()
    if (options.signal?.aborted) throw new DOMException('请求已取消', 'AbortError')
    let next: ScriptOperation | null
    try {
      next = await request(options.signal)
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') throw error
      return { state: 'unknown', operation }
    }
    if (!next || !sameScriptOperation(initial, next)) return { state: 'unknown', operation }
    operation = next
  }
  if (operation.error || operation.stage === 'failed') return { state: 'failed', operation }
  return { state: 'done', operation }
}
