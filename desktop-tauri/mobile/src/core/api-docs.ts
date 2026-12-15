import { apiCall } from './client'
import type { DocsApiResponse } from './docs-model'

/** GET /api/docs?locale=&rev= —— 返回文档包 / unchanged+meta */
export function fetchDocs(
  locale: string,
  rev?: string,
  signal?: AbortSignal,
): Promise<DocsApiResponse> {
  const query = new URLSearchParams()
  query.set('locale', locale)
  if (rev) query.set('rev', rev)
  return apiCall<DocsApiResponse>(`/api/docs?${query.toString()}`, { signal })
}

/** POST /api/docs/refresh { locale } —— 立即检查官网文档更新（服务端 60s 冷却） */
export function refreshDocs(locale: string): Promise<DocsApiResponse> {
  return apiCall<DocsApiResponse>('/api/docs/refresh', { method: 'POST', body: { locale } })
}
