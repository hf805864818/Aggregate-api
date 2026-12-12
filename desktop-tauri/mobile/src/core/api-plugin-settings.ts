import { apiCall } from './client'

/**
 * 插件设置的手机端只读 / 受限写入口。
 *
 * 手机端只做「看得见 + 改两个开关」，四件事分开取：
 *
 *   · `GET  /api/plugins/settings`  → 检查计划（自动检查开关 / 间隔）、更新通道
 *     （正式版 / beta）、自动更新，以及两个 mode 字段（`follow` = 跟随软件）。
 *     写路径 `POST` 与桌面端同一份 `plugin_host::settings::configure`，
 *     服务端对写请求做管理员校验（`write_denied`），拿只读 Key 会 403。
 *   · `GET  /api/plugins/capacity`  → 运行容量的**生效值**（桌面端「运行容量」面板
 *     同一个快照）。手机端只展示上限，不改参。
 *   · `GET  /api/update/proxy`      → 「软件 / 插件更新」的出网线路（null = 直连）。
 *
 * 为什么分成三个请求而不是一个聚合接口：服务端没有聚合接口，且三者的鉴权面
 * 不同（容量与出网线路是全局设置，插件设置含管理员写路径）。手机端并行取，
 * 任一失败只影响自己那一行，不会把整节顶掉。
 */

/** `plugin_host::settings::SettingsMode`：follow = 跟随软件，custom = 独立配置 */
export type PluginSettingsMode = 'follow' | 'custom'

export type PluginSettings = {
  channelMode: PluginSettingsMode
  checkMode: PluginSettingsMode
  autoCheck: boolean
  interval: number
  stable: boolean
  beta: boolean
  autoUpdate: boolean
}

/** 插件设置的写载荷：只写要改的字段，服务端按 patch 合并。 */
export type PluginSettingsPatch = {
  autoUpdate?: boolean
  stable?: boolean
  beta?: boolean
}

/**
 * 运行容量快照（`ui-shared/runtime-capacity.ts` 的 `CapacitySnapshot` 子集）。
 *
 * 手机端只读 `effective.*`：它是「用户配的上限」与「机器资源推出来的上限」
 * 取小之后的生效值，正是用户问「现在能跑多少」时要的那个数。
 * `settings.maxConversations` 是用户显式填的值，`mode=auto` 时不准，不展示。
 */
export type PluginCapacitySnapshot = {
  settings?: {
    mode?: 'auto' | 'manual'
    maxConversations?: number
  }
  effective?: {
    conversations?: number
    interactive?: number
    background?: number
    images?: number
    connections?: number
  }
  revision?: string
}

/** 更新出网线路：`null` 表示直连；`label` 由服务端 `describe_account_proxy` 给。 */
export type UpdateProxyState = {
  proxy?: {
    source?: string
    label?: string
  } | null
}

/**
 * 两条**读**路径都是 `quiet`。
 *
 * 安全侧把 `role=user` 的读豁免收窄成显式路径表之后，`/api/plugins/settings` 与
 * `/api/plugins/capacity` 都不在表里（它们含全局配置），只读 Key 一律 403。
 * 不 quiet 的话，`client.ts` 的 403 `management_access_denied` 拦截会把整个 App
 * 顶成整页登录门禁 —— 用户只是想看设置页。交给调用方画锁定态（见
 * `SettingsView` 的 `pluginLocked`），登录按钮也在那里。
 */
export function fetchPluginSettings(signal?: AbortSignal): Promise<PluginSettings> {
  return apiCall<PluginSettings>('/api/plugins/settings', { signal, quiet: true })
}

export function savePluginSettings(patch: PluginSettingsPatch): Promise<PluginSettings> {
  return apiCall<PluginSettings>('/api/plugins/settings', { method: 'POST', body: patch })
}

export function fetchPluginCapacity(signal?: AbortSignal): Promise<PluginCapacitySnapshot> {
  return apiCall<PluginCapacitySnapshot>('/api/plugins/capacity', { signal, quiet: true })
}

export function fetchUpdateProxy(signal?: AbortSignal): Promise<UpdateProxyState> {
  return apiCall<UpdateProxyState>('/api/update/proxy', { signal })
}
