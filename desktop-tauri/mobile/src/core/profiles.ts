import { apiCall } from './client'

/**
 * 双形态接入档案（A2A-PLATFORM S2 的前端侧）。
 *
 * ── 后端契约 ────────────────────────────────────────────────
 *   GET    /api/profiles                  → { profiles, activeId, generation }
 *   POST   /api/profiles                  → { profile }        （kind / label / gatewayUrl / gatewayKey）
 *   POST   /api/profiles/{id}             → { profile }        （可选字段，未提供即保持原值）
 *   DELETE /api/profiles/{id}             → { deleted }        （生效中的档案会被后端拒绝）
 *   POST   /api/profiles/{id}/activate    → { profile, generation }
 *
 * 列表接口只回 `hasKey`，密钥只在 create / update 的入参里出现一次 —— 前端同样
 * 不缓存明文，编辑时留空即「保持原密钥」（见网关侧 `core::profiles::update` 的
 * `key = None` 分支）。
 */

export type ProfileKind = 'local' | 'gateway'

export type ProfileEntry = {
  id: string
  kind: ProfileKind | string
  label: string
  gatewayUrl: string
  generation: number
  active: boolean
  hasKey: boolean
  createdAt: number
  updatedAt: number
}

export type ProfilesPayload = {
  profiles?: ProfileEntry[]
  activeId?: string | null
  generation?: number
}

/**
 * 列表读的超时上限。
 *
 * 这条请求挂在会话刷新之后、界面门禁之前 —— 它不返回，`profilesStatus` 就永远
 * 停在 `loading`，设置页的「接入方式」一节也会一直是骨架。所以必须自带超时，
 * 而不是等浏览器的默认网络超时（那里可能是 30s+）。
 *
 * ── 为什么是 `quiet: true` ────────────────────────────────────
 * 这条是**只读列表**，它的 401 只说明「当前还没有管理面板会话」，不代表凭据失守。
 * 走默认路径会触发 `onAuthLost` → App 先把整页换成 `authLost` 拦截，压掉首装向导里
 * 刚打开的可取消登录（`openAuth()`）：用户被换到登录页，而缓存在 store 里的
 * `pendingLocalProfile` 还没写，登录完也不会续跑。
 * 读失败落 `profilesStatus = 'error'` 就够了 —— 界面照常可用，设置页给「重试」。
 */
const PROFILES_TIMEOUT_MS = 8000

export async function fetchProfiles(signal?: AbortSignal): Promise<ProfilesPayload> {
  const controller = new AbortController()
  let timedOut = false
  const forwardAbort = () => controller.abort()
  if (signal?.aborted) controller.abort()
  else signal?.addEventListener('abort', forwardAbort)
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, PROFILES_TIMEOUT_MS)
  try {
    return await apiCall<ProfilesPayload>('/api/profiles', {
      signal: controller.signal,
      quiet: true,
    })
  } catch (error) {
    if (timedOut) throw new Error('读取接入方式超时')
    throw error
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', forwardAbort)
  }
}

export type CreateProfileInput = {
  kind: ProfileKind
  label?: string
  gatewayUrl?: string
  gatewayKey?: string
}

export function createProfile(input: CreateProfileInput): Promise<{ profile?: ProfileEntry }> {
  return apiCall<{ profile?: ProfileEntry }>('/api/profiles', { method: 'POST', body: input })
}

/** `gatewayKey` 不传 = 保持原密钥；传空串 = 清空；传值 = 重新封存。 */
export type UpdateProfilePatch = {
  label?: string
  gatewayUrl?: string
  gatewayKey?: string
}

export function updateProfile(
  id: string,
  patch: UpdateProfilePatch,
): Promise<{ profile?: ProfileEntry }> {
  return apiCall<{ profile?: ProfileEntry }>(`/api/profiles/${encodeURIComponent(id)}`, {
    method: 'POST',
    body: patch,
  })
}

export function deleteProfile(id: string): Promise<{ deleted?: string }> {
  return apiCall<{ deleted?: string }>(`/api/profiles/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  })
}

export function activateProfile(
  id: string,
): Promise<{ profile?: ProfileEntry; generation?: number }> {
  return apiCall<{ profile?: ProfileEntry; generation?: number }>(
    `/api/profiles/${encodeURIComponent(id)}/activate`,
    { method: 'POST' },
  )
}

export function isLocalProfile(profile: ProfileEntry): boolean {
  return profile.kind === 'local'
}
