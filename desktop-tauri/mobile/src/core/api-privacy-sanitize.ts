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
 * `quiet: true`：401/403 不触发全局登录门禁，由抽屉内展示错误与刷新入口。
 */
export const privacyApi = {
  load: (signal?: AbortSignal) => apiCall<unknown>('/api/privacy', { signal, quiet: true }),
  save: (patch: PrivacyPatch) =>
    apiCall<unknown>('/api/privacy', { method: 'PUT', body: patch, quiet: true }),
  test: (text: string, config: PrivacyPatch) =>
    apiCall<unknown>('/api/privacy/test', { method: 'POST', body: { text, config }, quiet: true }),
}

export const sanitizeApi = {
  load: (signal?: AbortSignal) => apiCall<unknown>('/api/sanitize', { signal, quiet: true }),
  save: (patch: SanitizePatch) =>
    apiCall<unknown>('/api/sanitize', { method: 'PUT', body: patch, quiet: true }),
}
