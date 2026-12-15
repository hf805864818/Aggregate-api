import { apiCall } from './client'
import type {
  PluginCapacitySettings,
  PluginCapacitySnapshot,
  PluginSettings,
  PluginSettingsPatch,
  ProxyPoolItem,
  UpdateProxyDescription,
  UpdateProxyPayload,
  UpdateProxySaveResult,
  UpdateProxyState,
} from './plugins-settings-model'

export type {
  PluginCapacitySettings,
  PluginCapacitySnapshot,
  PluginSettings,
  PluginSettingsMode,
  PluginSettingsPatch,
  ProxyPoolItem,
  UpdateProxyDescription,
  UpdateProxyPayload,
  UpdateProxySaveResult,
  UpdateProxyState,
} from './plugins-settings-model'

/**
 * 插件设置的手机端读写入口（N-16 补齐写能力）。
 *
 * 四组接口分开取，任一失败只影响自己那一块，不会把整节顶掉：
 *
 *   · `GET  /api/plugins/settings`  → 检查计划（跟随软件 / 单独设置、自动检查开关 / 间隔）、
 *     更新通道（正式版 / beta）、自动更新。写路径是 **PATCH** 同一路径
 *     （`plugin_host::settings::configure`；旧代码写成 POST 会直接 405），
 *     服务端对写请求做管理员校验（`write_denied`），只读 Key 会 403。
 *   · `GET/PATCH /api/plugins/capacity` → 运行容量：GET 读生效值与修订号，
 *     PATCH 带 `{settings, revision}` 整份保存（修订号不匹配回 409，需重读）。
 *   · `GET  /api/update/proxy`      → 「软件 / 插件更新」的出网线路（null = 系统代理；
 *     `{source:'direct'}` = 直连；`{source:'pool', proxyId}` = 代理池条目）。
 *     `POST /api/update/proxy` `{proxy}` 换线路（写入口，需要管理员凭据）。
 *   · 代理池条目来自 `GET /api/proxies/pool`（`core/api.ts::fetchProxyPool`）。
 *
 * 全局设置对 `role=user` 的 Key 不开放读取（`http.rs::USER_READ_PATHS` 只放行
 * `/api/plugins` 四条只读入口），所以在读路径上统一 `quiet: true`：403 交调用方画
 * 锁定态（`pluginLocked` / 弹层里的「用管理员账号登录」），不把整个 App 顶成登录门禁。
 */
export function fetchPluginSettings(signal?: AbortSignal): Promise<PluginSettings> {
  return apiCall<PluginSettings>('/api/plugins/settings', { signal, quiet: true })
}

export function savePluginSettings(patch: PluginSettingsPatch): Promise<PluginSettings> {
  return apiCall<PluginSettings>('/api/plugins/settings', { method: 'PATCH', body: patch })
}

export function fetchPluginCapacity(signal?: AbortSignal): Promise<PluginCapacitySnapshot> {
  return apiCall<PluginCapacitySnapshot>('/api/plugins/capacity', { signal, quiet: true })
}

/** 保存运行容量：必须带当前修订号（`snapshot.revision`），服务端做乐观锁校验。 */
export function savePluginCapacity(
  settings: PluginCapacitySettings,
  revision: string,
): Promise<PluginCapacitySnapshot> {
  return apiCall<PluginCapacitySnapshot>('/api/plugins/capacity', {
    method: 'PATCH',
    body: { settings, revision },
  })
}

export function fetchUpdateProxy(signal?: AbortSignal): Promise<UpdateProxyState> {
  return apiCall<UpdateProxyState>('/api/update/proxy', { signal, quiet: true })
}

export function saveUpdateProxy(proxy: UpdateProxyPayload): Promise<UpdateProxySaveResult> {
  return apiCall<UpdateProxySaveResult>('/api/update/proxy', {
    method: 'POST',
    body: { proxy },
  })
}

/** 代理池条目（出网代理下拉用）。`quiet: true`：只读 Key 读 403 不触发整页登录门禁。 */
export async function fetchUpdateProxyPool(signal?: AbortSignal): Promise<ProxyPoolItem[]> {
  const result = await apiCall<{ items?: ProxyPoolItem[] }>('/api/proxies/pool', { signal, quiet: true })
  return Array.isArray(result?.items) ? result.items : []
}
