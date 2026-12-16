import { apiCall } from './client'
import type { PrivacyPatch } from './privacy-rules'
import type { SanitizePatch } from './sanitize-rules'

/**
 * 手机端「隐私脱敏 / 关键词替换」数据层。
 *
 * 端点与桌面端完全一致，不新增后端接口：
 *   GET  /api/privacy         → PrivacyState JSON
 *   PUT  /api/privacy         → PrivacyState JSON（带 revision 乐观锁，冲突 409）
 *   POST /api/privacy/test    → PrivacyPreviewResult（config 缺省用已存配置）
 *   GET  /api/sanitize        → SanitizeState JSON
 *   PUT  /api/sanitize        → SanitizeState JSON（部分更新；规则/提供商 null 恢复默认）
 *
 * 读接口 `quiet: true`：401/403 由抽屉内切锁定态；写接口不静默，
 * 401/403 走全局登录门禁，同时抽屉内也会切到锁定态。
 */
export const privacyApi = {
  load: (signal?: AbortSignal) => apiCall<unknown>('/api/privacy', { signal, quiet: true }),
  save: (patch: PrivacyPatch) =>
    apiCall<unknown>('/api/privacy', { method: 'PUT', body: patch }),
  test: (text: string, config: PrivacyPatch) =>
    apiCall<unknown>('/api/privacy/test', { method: 'POST', body: { text, config } }),
}

export const sanitizeApi = {
  load: (signal?: AbortSignal) => apiCall<unknown>('/api/sanitize', { signal, quiet: true }),
  save: (patch: SanitizePatch) =>
    apiCall<unknown>('/api/sanitize', { method: 'PUT', body: patch }),
}
