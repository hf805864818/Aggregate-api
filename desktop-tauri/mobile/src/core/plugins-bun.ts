import { ApiError, apiCall } from './client'
import {
  normalizeBunRuntime,
  type BunRuntimeSaveResult,
  type BunRuntimeTestResult,
  type ScriptBunMode,
  type ScriptOperation,
  type ScriptRuntimeState,
} from './plugins-bun-model'

export type {
  BunRuntimeSaveResult,
  BunRuntimeTestResult,
  ScriptBunEffectiveSource,
  ScriptBunEngine,
  ScriptBunMode,
  ScriptOperation,
  ScriptRuntimeState,
} from './plugins-bun-model'
export {
  bunRuntimeDirty,
  bunRuntimeSaveEnabled,
  bunSourceLabel,
  formatBunRuntimeBadge,
  isBunRuntimeUnsupported,
  isEmbeddedScriptEngine,
  normalizeBunRuntime,
  sameScriptOperation,
  validateBunCustomPath,
  waitBunRuntimeSwitch,
} from './plugins-bun-model'

/**
 * Bun 运行环境接口封装（`/api/plugins/scripts/runtime*`）。
 *
 * 读接口 `quiet: true`：`/api/plugins/scripts/runtime` 不在只读 Key 白名单里，
 * 403/401 时界面画锁定态，不把整个 App 顶成登录页。测试 / 保存是写动作。
 */
export async function fetchBunRuntime(signal?: AbortSignal): Promise<ScriptRuntimeState> {
  const raw = await apiCall<unknown>('/api/plugins/scripts/runtime', { signal, quiet: true })
  return normalizeBunRuntime(raw)
}

export async function testBunRuntime(
  mode: ScriptBunMode,
  customPath: string,
  signal?: AbortSignal,
): Promise<BunRuntimeTestResult> {
  return apiCall<BunRuntimeTestResult>('/api/plugins/scripts/runtime/test', {
    method: 'POST',
    body: { mode, customPath: customPath.trim() },
    signal,
  })
}

export async function saveBunRuntime(
  mode: ScriptBunMode,
  customPath: string,
): Promise<BunRuntimeSaveResult> {
  return apiCall<BunRuntimeSaveResult>('/api/plugins/scripts/runtime', {
    method: 'POST',
    body: { mode, customPath: customPath.trim() },
  })
}

/** 当前脚本插件后台任务（切换 Bun 运行时后用来轮询直到结束）。 */
export async function fetchScriptOperation(signal?: AbortSignal): Promise<ScriptOperation | null> {
  const payload = await apiCall<{ scripts?: { operation?: unknown } }>(
    '/api/plugins?scope=installed&icons=url',
    { signal },
  )
  const raw = payload?.scripts?.operation
  if (!raw || typeof raw !== 'object') return null
  const operation = raw as Record<string, unknown>
  return {
    operationId: typeof operation.operationId === 'string' ? operation.operationId : undefined,
    startedAt: typeof operation.startedAt === 'number' ? operation.startedAt : undefined,
    active: operation.active === true,
    action: typeof operation.action === 'string' ? operation.action : undefined,
    stage: typeof operation.stage === 'string' ? operation.stage : undefined,
    message: typeof operation.message === 'string' ? operation.message : undefined,
    error: typeof operation.error === 'string' && operation.error ? operation.error : null,
    target:
      operation.target && typeof operation.target === 'object'
        ? (operation.target as ScriptOperation['target'])
        : null,
  }
}

/** 403 / 401 判定（弹层用来区分「锁定态」与普通错误）。 */
export function isBunAccessDenied(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 401 || error.status === 403)
}
