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

export function fetchProfiles(signal?: AbortSignal): Promise<ProfilesPayload> {
  return apiCall<ProfilesPayload>('/api/profiles', { signal })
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
