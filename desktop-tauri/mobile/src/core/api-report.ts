import { apiCall } from './client'
import {
  reportCreditsPath,
  reportSummaryPath,
  type CustomDates,
  type ReportCreditReport,
  type ReportOrigin,
  type ReportRange,
  type ReportSummary,
} from './report-logic'

/**
 * 报表接口封装（手机端）：
 *   - GET /api/stats/summary?range=&startDate=&endDate=&origin=&view=&apiKey=&client=
 *   - GET /api/stats/credits?range=&startDate=&endDate=
 * 服务端字段口径见 desktop-tauri/src-tauri/server/src/server/api/stats_api.rs。
 * 不修改既有 api.ts 的 fetchStatsSummary，新页面统一走这里。
 */

export type ReportSummaryRequest = {
  range: ReportRange
  dates?: CustomDates
  origin?: ReportOrigin
  signal?: AbortSignal
}

export async function fetchReportSummary(request: ReportSummaryRequest): Promise<ReportSummary> {
  const built = reportSummaryPath({ range: request.range, dates: request.dates, origin: request.origin })
  if (!built.ok) throw new Error(built.error)
  return apiCall<ReportSummary>(built.path, { signal: request.signal })
}

export async function fetchReportCredits(
  range: ReportRange,
  dates?: CustomDates,
  signal?: AbortSignal,
): Promise<ReportCreditReport> {
  const built = reportCreditsPath(range, dates)
  if (!built.ok) throw new Error(built.error)
  const payload = await apiCall<ReportCreditReport>(built.path, { signal })
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('invalid credit report')
  }
  return {
    ...payload,
    startDate: String(payload.startDate || ''),
    endDate: String(payload.endDate || ''),
    currency: String(payload.currency || 'credit'),
    totalCreditUsed: Number(payload.totalCreditUsed) || 0,
    firstSnapshotAt: typeof payload.firstSnapshotAt === 'number' ? payload.firstSnapshotAt : null,
    accounts: Array.isArray(payload.accounts) ? payload.accounts : [],
  }
}

export async function fetchReportSourceDetail(
  range: ReportRange,
  dates: CustomDates | undefined,
  filter: { client?: string; apiKey?: string; origin?: ReportOrigin },
  signal?: AbortSignal,
): Promise<ReportSummary> {
  const built = reportSummaryPath({
    range,
    dates,
    origin: filter.origin,
    view: 'sourceDetail',
    client: filter.client,
    apiKey: filter.apiKey,
  })
  if (!built.ok) throw new Error(built.error)
  return apiCall<ReportSummary>(built.path, { signal })
}
