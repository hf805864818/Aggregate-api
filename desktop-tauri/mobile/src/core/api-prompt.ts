import type { PromptApi, PromptView } from '../../../ui-shared/settings-prompt-types'
import { apiCall } from './client'

/**
 * 手机端「系统提示词」数据层。
 *
 * 端点与桌面桥完全一致（server/src/server/http.rs）：
 *   GET  /api/prompt/rules           → PromptView
 *   PUT  /api/prompt/rules           → { config: {rules, fallback}, revision }（严格 camelCase）
 *   POST /api/prompt/rules/preview   → { config, sample }
 *   PUT  /api/prompt                 → 网关自带提示词开关/正文覆盖/解除降级（部分更新）
 *
 * 提交 config 前必须由调用方用 ui-shared 的 `configPayload()` 剥掉视图字段
 * （effectiveText / source / lines / fileError），否则服务端 deny_unknown_fields 会 400。
 *
 * 这里统一带 `quiet: true`：401/403 不触发全局登录门禁，让视图在抽屉里画
 * 「只读锁定态 + 用管理员账号登录」；错误仍以 ApiError（带 status）抛出。
 */
export const promptRestApi: PromptApi = {
  load: () => apiCall<PromptView>('/api/prompt/rules', { quiet: true }),
  save: ({ config, revision }) =>
    apiCall<PromptView>('/api/prompt/rules', { method: 'PUT', body: { config, revision }, quiet: true }),
  preview: ({ config, sample }) =>
    apiCall('/api/prompt/rules/preview', { method: 'POST', body: { config, sample }, quiet: true }),
  saveGateway: payload => apiCall('/api/prompt', { method: 'PUT', body: payload, quiet: true }),
}
