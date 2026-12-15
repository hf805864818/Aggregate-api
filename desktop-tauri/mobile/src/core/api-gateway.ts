import type {
  ClientIdentificationApi,
} from '../../../ui-shared/client-identification'
import { apiCall } from './client'

/**
 * 「设置 → 网关」一节的数据层（手机端）。
 *
 * ── 口径来源 ────────────────────────────────────────────────
 * 桌面端「设置 → 网关」由两部分拼成：
 *   · 网络访问（监听 0.0.0.0 / 网页管理面板）—— 这是**桌面壳**（Tauri App）自己的
 *     启动参数（`change_lan_access` 命令，改动要重启桌面应用），服务端没有任何
 *     HTTP 端点能改它。手机端只能读：`GET /api/system-info` 的 `deployment.host`
 *     （127.0.0.1 = 仅本机 / 0.0.0.0 = 已开放）与 `deployment.uiHosted`
 *     （网页管理面板是否随网关开放）。界面上按只读呈现，并引导回桌面端修改。
 *   · 客户端识别 —— 服务端既有 CRUD（`/api/client-identification` GET/PUT +
 *     `/preview` POST），手机端完整开放读写。
 *
 * 本机 API / 网页管理地址：手机连哪台网关，地址就是哪台的 base（手机侧本来就知道），
 * 不需要服务端再报局域网 IP —— 桌面端展示的是「网关所在机器」的地址，手机连的就是
 * 那个地址本身。提示文案沿用桌面端那句「本机地址不代表公网可达」。
 */

export type GatewaySystemInfo = {
  deployment?: {
    host?: string
    port?: number
    panelPort?: number
    uiHosted?: boolean
  }
  security?: {
    adminRegistered?: boolean
  }
}

export function fetchGatewaySystemInfo(signal?: AbortSignal): Promise<GatewaySystemInfo> {
  return apiCall<GatewaySystemInfo>('/api/system-info', { signal })
}

/**
 * 与桌面端 `islands/settings-client-identification.ts` 同一套三调用。
 * 保存带 revision 做并发校验（服务端 409 时会把「请重新读取」原样抛回来）。
 */
export const clientIdentificationApi: ClientIdentificationApi = {
  load: () => apiCall('/api/client-identification'),
  save: payload => apiCall('/api/client-identification', { method: 'PUT', body: payload }),
  preview: payload => apiCall('/api/client-identification/preview', { method: 'POST', body: payload }),
}
