/**
 * 设置杂项数据层（手机端）：G-21 captcha、S-10 品牌、S-13 管理员账号、
 * N-14 日志统计/导出/按筛选清空、N-15 提供商能力适配表。
 *
 * 纯逻辑与类型在 `settings-misc.ts`；本文件只管请求与响应归一。
 */

import {
  ApiError,
  apiCall,
  authHeaders,
  handleRawAuthFailure,
  refreshPanelAuth,
  refreshPanelAuthIfExpiring,
  resolveUrl,
} from './client'
import { markNetworkFailure, markNetworkSuccess } from './network'
import { serverIdentity } from './servers'
import {
  buildLogsDeleteQuery,
  buildLogsQuery,
  logsExportFilename,
  normalizeCaptchaSettings,
  normalizeLogStats,
  normalizePanelAccount,
  normalizeProviderDocs,
  parseBrandingResponse,
  sanitizeLogExportFilename,
  type Branding,
  type BrandingPatch,
  type CaptchaPatch,
  type CaptchaSettings,
  type LogLevelFilter,
  type LogStatsCounts,
  type PanelAccount,
  type ProviderDocsView,
} from './settings-misc'

/* ─── G-21 机器人校验 ─────────────────────────────────────── */

export async function fetchCaptchaSettings(signal?: AbortSignal): Promise<CaptchaSettings> {
  return normalizeCaptchaSettings(await apiCall('/api/captcha', { signal, quiet: true }))
}

export async function saveCaptchaSettings(patch: CaptchaPatch): Promise<CaptchaSettings> {
  return normalizeCaptchaSettings(
    await apiCall('/api/captcha', { method: 'PUT', body: patch }),
  )
}

/* ─── S-10 品牌设置 ───────────────────────────────────────── */

function resolveBranding(raw: unknown): Branding {
  const parsed = parseBrandingResponse(raw)
  return {
    displayName: parsed.displayName,
    logoUrl: parsed.logoUrl ? resolveUrl(parsed.logoUrl) : null,
  }
}

/** 读品牌走公开端点（未登录也能拿到当前名称 / Logo 地址）。 */
export async function fetchBranding(signal?: AbortSignal): Promise<Branding> {
  return resolveBranding(await apiCall('/api/panel/branding', { signal, quiet: true }))
}

export async function saveBranding(patch: BrandingPatch): Promise<Branding> {
  return resolveBranding(
    await apiCall('/api/branding', { method: 'PUT', body: patch }),
  )
}

/* ─── S-13 管理员账号 ─────────────────────────────────────── */

export async function fetchPanelAccount(signal?: AbortSignal): Promise<PanelAccount> {
  return normalizePanelAccount(await apiCall('/api/panel/account', { signal, quiet: true }))
}

/* ─── N-14 日志：统计 / 按筛选清空 / 按筛选导出 ───────────── */

export async function fetchLogStats(signal?: AbortSignal): Promise<LogStatsCounts> {
  return normalizeLogStats(await apiCall('/api/logs/stats', { signal, quiet: true }))
}

export async function clearLogsFiltered(params: {
  level?: LogLevelFilter
  keyword?: string
}): Promise<{ removed?: number; total?: number }> {
  const query = buildLogsDeleteQuery(params)
  return apiCall(`/api/logs?${query}`, { method: 'DELETE' })
}

/**
 * `GET /api/logs/download` 返回 JSONL 纯文本（不是 JSON 信封），
 * 所以不能走 `apiCall`，这里复用同一套鉴权头 + 401 刷新重试。
 */
export async function downloadLogsText(params: {
  level?: LogLevelFilter
  keyword?: string
  query?: string
}): Promise<{ text: string; filename: string }> {
  const query = params.query !== undefined ? params.query : buildLogsQuery(params)
  const path = query ? `/api/logs/download?${query}` : '/api/logs/download'
  const identity = serverIdentity()
  const send = async (): Promise<Response> => {
    try {
      const response = await fetch(resolveUrl(path), { headers: authHeaders() })
      if (response.status !== 502 && response.status !== 503 && response.status !== 504) {
        markNetworkSuccess(identity)
      }
      return response
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'AbortError')) {
        markNetworkFailure(error instanceof Error ? error.message : String(error), identity)
      }
      throw error
    }
  }
  await refreshPanelAuthIfExpiring()
  let response = await send()
  if (response.status === 401 && (await refreshPanelAuth())) {
    response = await send()
  }
  if (!response.ok) {
    const raw = await response.text().catch(() => '')
    let message = raw.trim()
    let parsedPayload: unknown = null
    try {
      parsedPayload = JSON.parse(raw)
      const parsed = parsedPayload as { error?: { message?: string } | string }
      if (typeof parsed?.error === 'string') message = parsed.error
      else if (parsed?.error?.message) message = parsed.error.message
    } catch {
      /* 非 JSON 错误体保持原文 */
    }
    handleRawAuthFailure(response.status, parsedPayload)
    if (response.status === 502 || response.status === 503 || response.status === 504) {
      markNetworkFailure(`HTTP ${response.status}`, identity)
    }
    throw new ApiError(message || `HTTP ${response.status}`, response.status)
  }
  const text = await response.text()
  const disposition = response.headers.get('content-disposition') || ''
  const match = /filename="?([^";]+)"?/i.exec(disposition)
  return {
    text,
    filename: sanitizeLogExportFilename(match?.[1]?.trim() || '', logsExportFilename()),
  }
}

/* ─── N-15 提供商能力适配表 ───────────────────────────────── */

export async function fetchProviderDocs(
  rev = '',
  signal?: AbortSignal,
): Promise<ProviderDocsView> {
  const path = rev
    ? `/api/plugins?scope=docs&rev=${encodeURIComponent(rev)}`
    : '/api/plugins?scope=docs'
  return normalizeProviderDocs(await apiCall(path, { signal, quiet: true }))
}
