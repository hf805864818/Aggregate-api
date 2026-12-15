import { apiCall } from './client'
import { createCustomProvider, saveCustomProviderModels } from './api'
import {
  ccSwitchCreatePayload,
  ccSwitchModelsPayload,
  type AccountsExportData,
  type CcSwitchProvider,
  type CcSwitchScan,
  type ExportFileSelection,
  type ExportFilesResponse,
  type ImportPayload,
  type ImportResponse,
} from './accounts-transfer'

/**
 * 手机端账号导出 / 导入 / cc-switch 扫描的接口封装（G-17）。
 *
 * 端点与桌面壳 commands.rs、web_shim.rs 完全同源：
 *   GET  /api/accounts/export          -> AccountsExportData（apiCall 已剥 {success,data} 信封）
 *   POST /api/accounts/export-files    { id } | { provider } -> { total, files, failed }
 *   POST /api/accounts/import          { accounts, customProviders?, mode: 'merge' } -> ImportResponse
 *   GET  /api/import/cc-switch         -> CcSwitchScan（扫描网关所在机器的 ~/.cc-switch/cc-switch.db）
 */

export function fetchAccountsExport(signal?: AbortSignal): Promise<AccountsExportData> {
  return apiCall<AccountsExportData>('/api/accounts/export', { signal })
}

export function fetchAccountExportFiles(
  selection: ExportFileSelection,
  signal?: AbortSignal,
): Promise<ExportFilesResponse> {
  return apiCall<ExportFilesResponse>('/api/accounts/export-files', {
    method: 'POST',
    body: selection,
    signal,
  })
}

export function importAccountsPayload(
  payload: ImportPayload,
  signal?: AbortSignal,
): Promise<ImportResponse> {
  return apiCall<ImportResponse>('/api/accounts/import', {
    method: 'POST',
    body: payload,
    signal,
  })
}

export function fetchCcSwitchScan(signal?: AbortSignal): Promise<CcSwitchScan> {
  return apiCall<CcSwitchScan>('/api/import/cc-switch', { signal })
}

export type CcSwitchCreateResult = {
  providerId: string
  modelsSaved: boolean
  modelsError: string
}

/**
 * 单条 cc-switch 配置 → 新建自定义提供商 + 首个账号，成功后再写初始模型清单。
 *
 * 与桌面 add-provider-import.tsx 同口径：模型清单写入失败**不推翻**已经建好的
 * 提供商与账号（只带回 modelsError 供界面提示），导入计数仍算成功。
 */
export async function createProviderFromCcSwitch(
  item: CcSwitchProvider,
): Promise<CcSwitchCreateResult> {
  const created = await createCustomProvider(ccSwitchCreatePayload(item))
  const providerId = created?.provider?.id || ''
  const modelsPayload = ccSwitchModelsPayload(providerId, item)
  let modelsSaved = false
  let modelsError = ''
  if (modelsPayload) {
    try {
      await saveCustomProviderModels(modelsPayload)
      modelsSaved = true
    } catch (error) {
      modelsError = error instanceof Error ? error.message : String(error)
    }
  }
  return { providerId, modelsSaved, modelsError }
}
