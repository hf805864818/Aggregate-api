/**
 * A2A-MODEL-TEST-KEY-FIX：手机端「模型测试 / 指纹检测」所用管理员 API Key 的本地记忆。
 *
 * 背景：`/api/models/test`（以及指纹探针）服务端只认网关 API Key（`x-api-key` 或
 * `Authorization: Bearer <Key>`），**不认管理面板会话**。手机端以前不选 Key 时会把
 * 面板会话 token 当 Bearer 发出去，被服务端判成 `invalid_api_key`：界面弹出「所选
 * API Key 已失效、停用或不可用」。
 *
 * 这里只存所选 Key 的 **id**（不存明文 Key），与桌面端 `model-api-key-memory.ts` 的
 * `purpose='model-test'` 同一口径；`scope` 用当前服务器标识，避免切服务器后串 Key。
 */

const PREFIX = 'agent2api.mobile.model-test-key'

function storageKey(scope: string): string {
  return `${PREFIX}.${encodeURIComponent(scope || 'default')}`
}

export function readRememberedTestKeyId(scope: string): string {
  try {
    const value = localStorage.getItem(storageKey(scope))
    return value && value.trim().length <= 128 ? value.trim() : ''
  } catch {
    return ''
  }
}

export function rememberTestKeyId(scope: string, id: string): void {
  try {
    if (id && id.trim()) localStorage.setItem(storageKey(scope), id.trim())
    else localStorage.removeItem(storageKey(scope))
  } catch {
    /* 存储不可用时仅本次会话生效 */
  }
}

/**
 * 在「可用 Key 列表」里挑默认要用的那一把：
 *   1. 上次记住的 id（仍存在且可取）；
 *   2. 否则第一把可用 Key（优先 role=admin 的普通 Key，其次 env）。
 * 返回空串 = 列表为空。
 */
export function pickDefaultTestKeyId(
  keys: ReadonlyArray<{ id?: string; name?: string; role?: string; source?: string }>,
  remembered: string,
): string {
  const idOf = (key: { id?: string; name?: string }) => String(key.id || key.name || '').trim()
  if (remembered) {
    const hit = keys.find(key => idOf(key) === remembered)
    if (hit) return idOf(hit)
  }
  const admin = keys.find(key => key.source !== 'env' && key.role === 'admin')
  if (admin) return idOf(admin)
  const first = keys[0]
  return first ? idOf(first) : ''
}
