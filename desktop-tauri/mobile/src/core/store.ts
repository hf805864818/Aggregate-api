import { useSyncExternalStore } from 'react'
import {
  fetchCustomProviders,
  fetchGatewayConfig,
  fetchSession,
  type Account,
  type GatewayKey,
  type KeysPayload,
  type ManageModel,
  type SessionPayload,
} from './api'
import { syncProviderLabels } from './format'
import {
  getGatewayLocale,
  getUnitsPreference,
  setUnitsPreference,
  syncGatewayLocale,
  UNITS_EVENT,
  type UnitsPreference,
} from './units'
import {
  apiCall,
  clearPanelAuth,
  hasStoredCredential,
  setAuthLostHandler,
  storeApiKey,
} from './client'
import { syncGateway } from './keepalive'
import {
  PROFILE_BOOT_TIMEOUT_MS,
  ensureLocalGateway,
  isLocalGatewayBase,
  localGatewayReasonText,
  readLocalGatewayAutoStart,
  readLocalGatewayStatus,
  writeLocalGatewayAutoStart,
} from './local-gateway'
import { fetchProfiles, isLocalProfile, type ProfileEntry } from './profiles'
import {
  beginInitialConnecting,
  isNetworkEverConnected,
  setNetworkHandlers,
  syncNetworkTarget,
} from './network'
import { resetMobileFingerprintStore } from './model-fingerprint'
import {
  configurePageCacheBridge,
  markMobilePageCacheStale,
  resetMobilePageCache,
  scheduleMobilePreload,
  syncKeysCacheTimestamp,
} from './page-cache'
import { getCachedGatewayUpdate, type GatewayUpdateInfo } from './gateway-updater'
import { countUpdatableFromPluginsPayload } from './plugin-updater'
import { getCachedMobileUpdate, type MobileUpdateInfo } from './updater'
import { markProfileGateCompleted, markSetupPending, openModePicker } from './onboarding'
import {
  activeServer,
  apiBase,
  isPackaged,
  listServers,
  removeServer,
  saveServer,
  serverIdentity,
  setActiveServer,
  type ServerEntry,
} from './servers'
import {
  computeKeyboardHeight,
  computeScrollIntoViewDelta,
  computeVisibleBand,
  FOCUS_SCROLL_PADDING,
  findScrollableAncestor,
  isEditableTarget,
} from './keyboard-shift'

export type TabId = 'dashboard' | 'checkin' | 'scheduled' | 'accounts' | 'chat' | 'models' | 'routing' | 'keys' | 'settings'
export type ThemeMode = 'system' | 'light' | 'dark'

export const DEFAULT_NAV_TABS: readonly TabId[] = ['dashboard', 'checkin', 'accounts', 'chat', 'settings']
export const ALL_TAB_IDS: readonly TabId[] = [
  'dashboard',
  'checkin',
  'scheduled',
  'accounts',
  'chat',
  'models',
  'routing',
  'keys',
  'settings',
]
export const MAX_NAV_TABS = 6
const NAV_TABS_KEY = 'agent2api.mobile.navTabs'

export type SheetState =
  | { kind: 'servers' }
  | { kind: 'add-account'; defaultProvider?: string; initialTab?: 'plugin' | 'preset' | 'custom' }
  | { kind: 'account-detail'; account: Account; initialQuotaTab?: 'windows' | 'models' }
  // 账号批量操作面板：accounts 是本次选中的账号；allAccounts 是当前已加载的账号列表，
  // 供「全部启用中的账号将被禁用/删除」的兜底提醒判断存活账号（与桌面 confirmOperation 同口径）。
  | { kind: 'accounts-batch'; accounts: Account[]; allAccounts: Account[] }
  | { kind: 'accounts-groups' }
  | { kind: 'accounts-group-settings'; provider: string; label?: string }
  // 账号导出 / 导入 / cc-switch 导入（设置 → 应用更新与数据安全）：单抽屉内分三段。
  | { kind: 'accounts-transfer' }
  | { kind: 'model-test'; model: ManageModel; initialMode?: 'connectivity' | 'fingerprint' }
  | { kind: 'model-fingerprint'; model?: ManageModel; models?: ManageModel[] }
  | { kind: 'model-batch-fingerprint'; models: ManageModel[] }
  | { kind: 'model-mappings' }
  | { kind: 'model-config'; model: ManageModel }
  | { kind: 'models-fetch'; providerId?: string; customProviderId?: string }
  | { kind: 'models-providers'; focus?: 'custom' | 'create' | 'add-model'; onSelectProvider?: (provider: string) => void }
  | { kind: 'key-editor'; item?: GatewayKey }
  | { kind: 'key-cc-switch'; item: GatewayKey }
  | { kind: 'docs' }
  | { kind: 'system-info' }
  | { kind: 'requests' }
  | { kind: 'routing-trace'; request?: { id?: string; ts?: number; model?: string }; fromRequests?: boolean }
  | { kind: 'logs' }
  | { kind: 'forwarding-config' }
  // 设置 → 安全：隐私脱敏完整规则编辑器（S-08）
  | { kind: 'privacy' }
  // 设置 → 安全：关键词替换完整规则编辑器（S-09）
  | { kind: 'sanitize' }
  | { kind: 'usage-schedule' }
  | { kind: 'nav-customizer' }
  | { kind: 'password' }
  | { kind: 'notifications' }
  | { kind: 'oauth' }
  | { kind: 'plugin-updates' }
  | { kind: 'pricing'; provider?: string; model?: string; pricing?: import('./pricing').ModelPricingInfo | null }
  // 插件商店是整屏覆盖层（列表 → 详情两级），不是底部抽屉：这里只登记「开没开」，
  // 列表与详情的选中态留在这个组件内部，按 esc/返回逐级退出。
  | { kind: 'plugin-store' }
  // Agent 配置（G-02）：整屏覆盖层，列表 → 客户端详情 → 表单 / 预览抽屉；只操作网关所在机。
  | { kind: 'agent-config' }
  // 客户端识别（设置 → 网关）：底部抽屉里再叠编辑抽屉，两级都走本组件。
  | { kind: 'client-identification' }
  // 网关转发增强（设置 → 网关）：心跳保活 / 图片压缩 / models.dev / 网页工具调用。
  | { kind: 'gateway-advanced' }
  // 系统提示词（设置 → 监控与转发）：底部抽屉里再叠规则/正文/网关编辑抽屉，两级都走本组件。
  | { kind: 'prompt-rules' }
  // 统计报表整屏页（KPI 之外的维度/趋势/热力图/缓存/积分/来源透视）。
  | { kind: 'report' }
  // 数据管理（设置 → 数据）：云同步 / 整库备份恢复 / 数据保留 / 数据存储（G-22 + S-12）
  | { kind: 'data-settings' }
  // 网络代理（设置 → 监控与转发）：代理池列表 + 新增/编辑/删除/测试设置子弹层。
  | { kind: 'proxies' }
  // MCP & Skills（设置 → 工具服务）：整屏覆盖层，列表 → 详情两级都在 ToolsView 内部。
  | { kind: 'mcp-skills' }
  // 插件设置写能力（设置 → 插件）：检查计划 / 运行容量 / 出网代理 / Bun 运行环境。
  | { kind: 'plugin-check' }
  | { kind: 'plugin-capacity' }
  | { kind: 'plugin-proxy' }
  | { kind: 'plugin-bun' }
  // 设置杂项：机器人校验 / 品牌 / 管理员账号 / 提供商能力表 / 反馈与交流群
  | { kind: 'captcha' }
  | { kind: 'branding' }
  | { kind: 'admin-account' }
  | { kind: 'provider-docs' }
  | { kind: 'about-links'; section: 'feedback' | 'community' }
  | null

export type ToastItem = {
  id: number
  text: string
  tone: 'info' | 'success' | 'danger'
}

/**
 * 双形态档案的加载态：
 *   idle    还没问过（未连接 / 首帧）
 *   loading 请求在途
 *   ready   读到了（空数组代表「首装，需要进向导」）
 *   error   读失败（老网关没有这条接口 / 网络断了）—— 此时不拦主界面
 */
export type ProfilesStatus = 'idle' | 'loading' | 'ready' | 'error'

/** 本机接入的「待续跑」状态：向导里选了本机、但还没有管理面板会话时暂存。 */
export type PendingLocalProfile = {
  label: string
  /** 向导为登录临时写入的服务器 id；取消时按它回滚，不误删用户原有的地址。 */
  serverId: string
}

/**
 * 冷启动自启本机网关的阶段。
 *
 *   idle     还没试过（App 刚起来 / 用户刚打开开关 / 刚点过「重试」）
 *   running  正在拉起（等 `ensureLocalGateway` 到运行态，最多 `PROFILE_BOOT_TIMEOUT_MS`）
 *   done     已经在跑，或本来就在跑
 *   skipped  不该自启：开关关着 / 不是原生包 / 当前档案不是 local / 插件或库不可用
 *   failed   该起但没起来 —— 只记 `lastError`，界面给一条「重试」，**不踢登录页**
 *
 * 状态只前进：一次 App 生命周期内自动尝试**只发生一次**（并发闸 + 阶段判定），
 * 切页、重连、反复 `refresh()` 都不会重启网关 —— 重启一次就是一次 3065 断连。
 */
export type LocalGatewayAutoPhase = 'idle' | 'running' | 'done' | 'skipped' | 'failed'

export type LocalGatewayAutoState = {
  /** 用户偏好（设置页「App 启动时自动启动」），持久化在 localStorage，默认开 */
  enabled: boolean
  phase: LocalGatewayAutoPhase
  /** 失败原因；`phase === 'failed'` 时上屏，其余情况为空串 */
  lastError: string
}

export type AppState = {
  tab: TabId
  prevTab: TabId
  navTabs: TabId[]
  sheet: SheetState
  theme: ThemeMode
  resolvedDark: boolean
  unitsPref: UnitsPreference
  gatewayLocale: string
  packaged: boolean
  server: ServerEntry | null
  servers: ServerEntry[]
  session: SessionPayload | null
  keysData: KeysPayload | null
  loading: boolean
  sessionError: string
  authLost: 'login' | 'key' | null
  /**
   * 用户主动点开的「登录管理面板」页。
   *
   * 与 `authLost` 分开：`authLost` 是凭证失守触发的整页拦截（盖住主界面，但左上角
   * 仍留「返回」），这个是一次性覆盖层 —— 只用 Key 登录的用户也能从设置页主动去登
   * 管理员，点「关闭」就退回原来的页面。合进 `authLost` 会把「用户主动去登录」和
   * 「凭证被服务端否掉」混成同一种状态，取消入口也就跟着变成整页门禁。
   */
  authPrompt: boolean
  mobileUpdate: MobileUpdateInfo | null
  profiles: ProfileEntry[]
  profilesActiveId: string
  profilesStatus: ProfilesStatus
  profilesError: string
  /** 这批档案属于哪一台服务器（serverIdentity）。服务器变了就要整体丢弃。 */
  profilesIdentity: string
  profileWizardOpen: boolean
  /** 首装向导的预置形态：首装页选「用本机网关」进来时是 local，其余为 null。 */
  profileWizardPreset: 'local' | 'gateway' | null
  /** 登录后续跑的本机接入；非空时 AuthGateView 登录成功会自动把建档跑完。 */
  pendingLocalProfile: PendingLocalProfile | null
  /** 冷启动自启本机网关的偏好与阶段（见 `LocalGatewayAutoState`） */
  localGateway: LocalGatewayAutoState
  gatewayUpdate: GatewayUpdateInfo | null
  pluginUpdateCount: number
  toasts: ToastItem[]
  revision: number
  refreshSeq: number
}

const THEME_KEY = 'workbuddy-desktop-theme'

function readStoredTheme(): ThemeMode {
  try {
    const v =
      localStorage.getItem(THEME_KEY) || localStorage.getItem('agent2api.mobile.theme')
    if (v === 'light' || v === 'dark' || v === 'system') return v
  } catch {
    /* ignore */
  }
  return 'system'
}

function computeDark(mode: ThemeMode): boolean {
  if (mode === 'dark') return true
  if (mode === 'light') return false
  if (typeof window === 'undefined' || !window.matchMedia) return false
  return window.matchMedia('(prefers-color-scheme: dark)').matches
}

function applyDomTheme(isDark: boolean): void {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  root.dataset.theme = isDark ? 'dark' : 'light'
  root.classList.toggle('dark', isDark)
  root.style.colorScheme = isDark ? 'dark' : 'light'
  const metas = document.querySelectorAll('meta[name="theme-color"]')
  metas.forEach((meta, index) => {
    meta.setAttribute('content', isDark ? '#0f1013' : '#eef0f4')
    if (index === 0) meta.removeAttribute('media')
  })
}

function readStoredNavTabs(): TabId[] {
  try {
    const raw = localStorage.getItem(NAV_TABS_KEY)
    if (!raw) return [...DEFAULT_NAV_TABS]
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return [...DEFAULT_NAV_TABS]
    const valid = parsed.filter((id): id is TabId => ALL_TAB_IDS.includes(id as TabId))
    const unique: TabId[] = []
    for (const id of valid) if (!unique.includes(id)) unique.push(id)
    if (!unique.includes('dashboard')) unique.unshift('dashboard')
    if (!unique.includes('settings')) unique.push('settings')
    return unique.slice(0, MAX_NAV_TABS)
  } catch {
    return [...DEFAULT_NAV_TABS]
  }
}

function saveNavTabs(tabs: TabId[]): TabId[] {
  const unique: TabId[] = []
  for (const id of tabs) {
    if (ALL_TAB_IDS.includes(id) && !unique.includes(id)) unique.push(id)
  }
  if (!unique.includes('dashboard')) unique.unshift('dashboard')
  if (!unique.includes('settings')) unique.push('settings')
  const normalized = unique.slice(0, MAX_NAV_TABS)
  try {
    localStorage.setItem(NAV_TABS_KEY, JSON.stringify(normalized))
  } catch {
    // 忽略
  }
  return normalized
}

const initialTheme = readStoredTheme()
const initialDark = computeDark(initialTheme)
applyDomTheme(initialDark)

let state: AppState = {
  tab: 'dashboard',
  prevTab: 'dashboard',
  navTabs: readStoredNavTabs(),
  sheet: null,
  theme: initialTheme,
  resolvedDark: initialDark,
  unitsPref: getUnitsPreference(),
  gatewayLocale: getGatewayLocale(),
  packaged: isPackaged(),
  server: activeServer(),
  servers: listServers(),
  session: null,
  keysData: null,
  loading: false,
  sessionError: '',
  authLost: null,
  authPrompt: false,
  mobileUpdate: null,
  profiles: [],
  profilesActiveId: '',
  profilesStatus: 'idle',
  profilesError: '',
  profilesIdentity: '',
  profileWizardOpen: false,
  profileWizardPreset: null,
  pendingLocalProfile: null,
  localGateway: { enabled: readLocalGatewayAutoStart(), phase: 'idle', lastError: '' },
  gatewayUpdate: null,
  pluginUpdateCount: 0,
  toasts: [],
  revision: 0,
  refreshSeq: 0,
}

const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of listeners) listener()
}

function patchState(partial: Partial<AppState>): void {
  state = { ...state, ...partial }
  emit()
}

let toastSeq = 1
let refreshAbort: AbortController | null = null
let keysMutationSeq = 0

/**
 * 最近一次由 store 主动发起（或已有请求在途）的会话刷新对应哪个地址。
 *
 * `selectServer` / `upsertServer` / `deleteServer` 都会自己刷新一次，App 的
 * `[server.base]` effect 只负责冷启动那一刀。没有这笔账，同一次地址变更会打
 * 两条 `/api/session`；其中一条抢在凭据写入之前，只会拿回 401，把首装向导里
 * 可取消的登录顶成整页 `authLost` 拦截。
 */
let refreshedBase = ''

/**
 * 上一次写进 iOS UserDefaults 的网关地址。
 *
 * `refresh()` 会因为重连、切页、手动刷新反复触发，而 `KeepAlive.setGateway` 每次
 * 都会重启心跳计时。同一个地址只写一次：地址没变就没有新信息，重复调只会让
 * 心跳序列多出一堆没有意义的断点。
 */
let syncedGatewayBase = ''

function syncKeepAliveGateway(base: string | null | undefined): void {
  const url = (base || '').trim()
  if (!url || url === syncedGatewayBase) return
  syncedGatewayBase = url
  void syncGateway(url)
}

/* ─── 冷启动自启本机网关 ───────────────────────────────────── */

/**
 * 自动拉起本机网关的**并发闸**。
 *
 * 为什么需要它：`refresh()` 会在冷启动、切服务器、重连、手动刷新时反复进来，
 * 而拉起网关是「一次 App 生命周期只做一次」的事 —— 每次都试一遍会让 3065 端口
 * 反复停 / 起（KeepAlive 心跳、正在跑的请求全断），失败时还会刷一串重复的错误。
 * 所以：同一时刻只跑一个 Promise，跑过一次（成功 / 失败 / 跳过）阶段就不再回
 * `idle`，只有用户点「重试」才会把它打回 `idle` 再来一次。
 */
let localGatewayAutoRun: Promise<void> | null = null

function patchLocalGateway(partial: Partial<LocalGatewayAutoState>): void {
  patchState({ localGateway: { ...state.localGateway, ...partial } })
}

/**
 * 现在该不该自启本机网关。
 *
 * 三条都要成立：
 *   1. 偏好开着（设置页可关，默认开）；
 *   2. 原生包 —— 网页 / PWA 没有本机网关这个进程，`isPackaged()` 为假；
 *   3. 当前接入点是本机网关：地址就是 `http://127.0.0.1:3065`，或当前激活档案
 *      `kind === 'local'`。
 *
 * 第 3 条为什么要看两个来源：冷启动时 `refreshProfiles()` 还没跑（它挂在第一次
 * 成功的 `/api/session` 之后），`profiles` 是空的，拿不到 activeId —— 而
 * `apiBase()` 此刻已经有值了。反过来说，档案是 local 但地址表还没写（向导里
 * 刚建档）时靠档案判断。两者取或，冷启动与切换后都成立。
 */
function shouldAutoStartLocalGateway(): boolean {
  if (!state.localGateway.enabled) return false
  if (!isPackaged()) return false
  if (isLocalGatewayBase(apiBase())) return true
  const active = state.profiles.find(item => item.id === state.profilesActiveId)
  return Boolean(active && isLocalProfile(active))
}

async function runLocalGatewayAutoStart(): Promise<void> {
  patchLocalGateway({ phase: 'running', lastError: '' })
  try {
    // 先读一次状态把「压根没法跑」与「没跑起来」分开：
    // 插件没注册 / native 库没链上时 start 必失败，那是安装包的问题，
    // 设置页「本机网关」一节已经说得很清楚，不必再拿一条失败提示打扰用户。
    const status = await readLocalGatewayStatus(true)
    if (!status.supported || !status.available) {
      patchLocalGateway({ phase: 'skipped', lastError: localGatewayReasonText(status.reason) })
      return
    }
    // 已经在跑就直接返回（`ensureLocalGateway` 内部会读 running 短路，不重启）。
    await ensureLocalGateway(PROFILE_BOOT_TIMEOUT_MS)
    patchLocalGateway({ phase: 'done', lastError: '' })
  } catch (error) {
    // 失败**不抛、不踢登录页**：登录解决不了「3065 没人监听」。
    // 只记原因，由提示条给一条「重试」。
    patchLocalGateway({
      phase: 'failed',
      lastError: error instanceof Error ? error.message : String(error),
    })
  }
}

/**
 * App 启动时把本机网关拉起来的唯一入口（冷启动那一刀）。
 *
 * 调用点在 `refresh()` 的最前面 —— 必须早于首个 `/api/session`：客户端一旦先
 * 拿着 `127.0.0.1:3065` 去打会话，而网关还没监听，得到的只是一条连接失败，
 * 界面会说「无法连接网关」，用户会以为是登录 / 插件的问题。
 */
export function ensureLocalGatewayOnBoot(): Promise<void> {
  if (localGatewayAutoRun) return localGatewayAutoRun
  if (state.localGateway.phase !== 'idle') return Promise.resolve()
  if (!shouldAutoStartLocalGateway()) {
    patchLocalGateway({ phase: 'skipped', lastError: '' })
    return Promise.resolve()
  }
  localGatewayAutoRun = runLocalGatewayAutoStart().finally(() => {
    localGatewayAutoRun = null
  })
  return localGatewayAutoRun
}

/**
 * 档案切片的整体复位。
 *
 * 两条路径都要用它：切服务器（旧服务器的档案不能留在新服务器上）、以及
 * 「读到一半换了服务器」（旧请求回来时认不出这批数据属于谁）。
 */
function profilesResetPatch(
  identity = '',
  status: ProfilesStatus = 'idle',
): Partial<AppState> {
  return {
    profiles: [],
    profilesActiveId: '',
    profilesStatus: status,
    profilesError: '',
    profilesIdentity: identity,
  }
}

/* ─── 返回键拦截栈（后进先出） ───────────────────────────── */

/**
 * 覆盖层内部「再退一级」的处理器。
 *
 * ── 为什么需要它 ────────────────────────────────────────────────
 * `App` 的 Android `backButton` 原来只看 `current.sheet`：有覆盖层就
 * `store.closeSheet()`。可商店 / 插件源是**多层**的 —— 商店里有「列表 → 详情」，
 * 提供商插件里还能再叠一层「插件源」管理。一层一个 `sheet` 字段表达不了深度，
 * 于是「提供商详情」「定时任务详情」「插件源」里按返回键会**整层退出商店**，
 * 源管理里填了一半的表单直接没了。
 *
 * ── 约定 ────────────────────────────────────────────────────────
 * 覆盖层把自己「后退一级」的实现压进这个栈，卸载 / 关闭时弹出；`App` 的
 * 返回键先 `runBackHandler()`，返回 `true` 就**不再** `closeSheet()`。
 * 谁后压谁先被调用（LIFO），与视觉上的覆盖层先后顺序一致。
 *
 * ── 为什么弹出要能按函数身份 ────────────────────────────────────
 * React 的 effect 清理顺序不保证「先挂载的先清理」：插件源那一层可能晚于商店
 * 挂载却先卸载。无参弹出只会弹栈顶，弹错层会让栈越用越歪 —— 所以
 * `pushBackHandler` 直接返回一个按身份移除的句柄，调用方不必自己记住配对关系。
 */
export type BackHandler = () => void

const backHandlers: Array<{ fn: BackHandler }> = []

/** 压入一个返回键处理器，返回「弹出它」的句柄（供 effect 清理直接使用）。 */
export function pushBackHandler(fn: BackHandler): () => void {
  const entry = { fn }
  backHandlers.push(entry)
  return () => popBackHandler(entry.fn)
}

/**
 * 弹出返回键处理器。
 *
 * 不传参数时弹栈顶；传了函数就按身份移除那一层（见上文「为什么弹出要能按函数
 * 身份」）。传了一个不在栈里的函数时什么都不做 —— 清理跑两次是常态
 * （StrictMode 双挂载、组件被 React 主动卸载），第二次不该误伤别的层。
 */
export function popBackHandler(fn?: BackHandler): void {
  if (!fn) {
    backHandlers.pop()
    return
  }
  for (let index = backHandlers.length - 1; index >= 0; index -= 1) {
    if (backHandlers[index].fn === fn) {
      backHandlers.splice(index, 1)
      return
    }
  }
}

/**
 * 跑一次栈顶处理器。
 *
 * 返回 `true` = 这一层接住了返回键（外层不要自己关覆盖层）；
 * 返回 `false` = 覆盖层内部没有「上一级」，交给 `App` 原有逻辑收尾。
 */
export function runBackHandler(): boolean {
  const top = backHandlers[backHandlers.length - 1]
  if (!top) return false
  top.fn()
  return true
}

/** 当前压了几层（自检 / 调试用，不参与渲染）。 */
export function backHandlerDepth(): number {
  return backHandlers.length
}

export const store = {
  getState(): AppState {
    return state
  },

  /**
   * 覆盖层压栈 / 出栈 / 跑栈顶 —— 挂到 `store` 上只为让视图层统一从一处拿，
   * 不想为三个小函数多造一个模块。实现见模块顶部的同名自由函数。
   */
  pushBackHandler,
  popBackHandler,
  runBackHandler,
  backHandlerDepth,

  subscribe(listener: () => void): () => void {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },

  setTab(tab: TabId): void {
    if (state.tab === tab && !state.sheet) return
    const prevTab = state.tab !== tab && state.navTabs.includes(state.tab) ? state.tab : state.prevTab
    patchState({ tab, prevTab, sheet: null })
  },

  returnFromSubPage(): void {
    const target = state.navTabs.includes(state.prevTab) ? state.prevTab : state.navTabs[0] || 'dashboard'
    patchState({ tab: target, sheet: null })
  },

  setNavTabs(next: TabId[]): void {
    const navTabs = saveNavTabs(next)
    patchState({ navTabs })
  },

  resetNavTabs(): void {
    const navTabs = saveNavTabs([...DEFAULT_NAV_TABS])
    patchState({ navTabs })
  },

  setUnitsPref(unitsPref: UnitsPreference): void {
    setUnitsPreference(unitsPref)
    patchState({ unitsPref, revision: state.revision + 1 })
  },

  openSheet(sheet: SheetState): void {
    patchState({ sheet })
  },

  closeSheet(): void {
    if (!state.sheet) return
    patchState({ sheet: null })
  },

  setTheme(theme: ThemeMode): void {
    try {
      localStorage.setItem(THEME_KEY, theme)
    } catch {
      /* ignore */
    }
    const resolvedDark = computeDark(theme)
    applyDomTheme(resolvedDark)
    patchState({ theme, resolvedDark })
  },

  /**
   * 凭证失守（或被引导去登录）时的整页拦截状态。
   *
   * ── 为什么这里必须顺手清 `sheet` ──────────────────────────────
   * `AuthGateView` 渲染在普通文档流（`.fc-app-shell`，没有定位、没有层级），而
   * 商店 `/ 插件源 / 其它覆盖层是 `position: fixed; z-index: 60` 的 portal。
   * 覆盖层留着不关，登录页就被压在**下面**：用户看到的是「点了去登录，什么都没
   * 发生」，按返回键又只会清掉 `authLost`（`App` 的第一条分支），覆盖层仍在，
   * 原样回到进店那一屏 —— 问题一步没解决。
   *
   * 把清 `sheet` 放在这一个入口，是因为触发点很多：商店里的「去登录」、
   * `client.ts` 的 401 / 403 全局拦截、设置页的连接检查……逐个改必然漏一个。
   * 传 `null`（退出登录页）时**不动** `sheet`：那一路是「回到原来的界面」。
   */
  setAuthLost(authLost: 'login' | 'key' | null): void {
    if (authLost) {
      patchState({ authLost, sheet: null })
      return
    }
    patchState({ authLost })
  },

  /**
   * 打开管理员登录页（设置页「登录管理面板」）。
   *
   * 复用 `AuthGateView` 的登录表单 —— 那就是唯一一套账号 / 密码 / 验证码 / 第三方登录
   * 界面，再写一套只会和它漂移。这里只负责把「要不要显示」从 `authLost` 里拆出来，
   * 让它变成可取消的主动操作。
   */
  openAuth(): void {
    if (state.authPrompt) return
    patchState({ authPrompt: true, sheet: null })
  },

  closeAuth(): void {
    if (!state.authPrompt) return
    patchState({ authPrompt: false })
  },

  setMobileUpdate(mobileUpdate: MobileUpdateInfo | null): void {
    patchState({ mobileUpdate })
  },

  /**
   * 设置页「App 启动时自动启动」开关（持久化到 localStorage，默认开）。
   *
   * 关掉时把阶段推成 `skipped` 并清掉错误：提示条立刻消失，行为回到「只有
   * 点『启动』才起」。打开时把阶段推回 `idle` 再走一次自启 —— 用户刚打开开关
   * 就想看到它生效，不必等到下次冷启动。
   */
  setLocalGatewayAutoStart(enabled: boolean): void {
    writeLocalGatewayAutoStart(enabled)
    if (!enabled) {
      patchLocalGateway({ enabled: false, phase: 'skipped', lastError: '' })
      return
    }
    patchLocalGateway({ enabled: true, phase: 'idle', lastError: '' })
    void ensureLocalGatewayOnBoot()
  },

  /**
   * 提示条 / 设置页的「重试」。
   *
   * 只有它会允许再自动尝试一次：把阶段打回 `idle`，`ensureLocalGatewayOnBoot`
   * 的并发闸与阶段判定才会重新放行。重试成功后 `phase` 回到 `done`，提示条消失。
   */
  retryLocalGatewayAutoStart(): void {
    if (!state.localGateway.enabled) return
    patchLocalGateway({ phase: 'idle', lastError: '' })
    void ensureLocalGatewayOnBoot()
  },
  setGatewayUpdate(gatewayUpdate: GatewayUpdateInfo | null): void {
    patchState({ gatewayUpdate })
  },

  setPluginUpdateCount(pluginUpdateCount: number): void {
    const next = Number.isFinite(pluginUpdateCount) ? Math.max(0, Math.floor(pluginUpdateCount)) : 0
    if (next !== state.pluginUpdateCount) patchState({ pluginUpdateCount: next })
  },

  getKeysMutationSeq(): number {
    return keysMutationSeq
  },

  setKeysData(
    keysData: KeysPayload | null,
    options?: { mutation?: boolean; expectedSeq?: number },
  ): void {
    if (
      !options?.mutation
      && options?.expectedSeq !== undefined
      && options.expectedSeq !== keysMutationSeq
    ) {
      return
    }
    if (options?.mutation) {
      keysMutationSeq += 1
    }
    if (keysData?.providers) syncProviderLabels(keysData.providers)
    syncKeysCacheTimestamp(Boolean(keysData))
    patchState({ keysData })
  },

  toast(text: string, tone: ToastItem['tone'] = 'info'): void {
    const id = toastSeq++
    patchState({ toasts: [...state.toasts.slice(-2), { id, text, tone }] })
    setTimeout(() => {
      patchState({ toasts: state.toasts.filter(item => item.id !== id) })
    }, 2600)
  },

  syncServers(): void {
    patchState({
      server: activeServer(),
      servers: listServers(),
    })
  },

  async selectServer(id: string): Promise<void> {
    const target = listServers().find(item => item.id === id)
    if (!target) return
    if (isLocalGatewayBase(target.base)) {
      try {
        await ensureLocalGateway(PROFILE_BOOT_TIMEOUT_MS)
      } catch (error) {
        store.toast(error instanceof Error ? error.message : String(error), 'danger')
        return
      }
    }
    setActiveServer(id)
    keysMutationSeq += 1
    resetMobilePageCache()
    resetMobileFingerprintStore()
    syncNetworkTarget(serverIdentity(), Boolean(activeServer()?.base))
    patchState({
      ...profilesResetPatch(),
      server: activeServer(),
      servers: listServers(),
      session: null,
      keysData: null,
      sessionError: '',
      authLost: null,
      mobileUpdate: null,
      gatewayUpdate: null,
      pluginUpdateCount: 0,
    })
    // 用户显式切换过服务器：目标网关即使 profiles 为空也不再按「首装」整页拦截。
    markSetupPending(false)
    markProfileGateCompleted(true)
    void store.refresh(true)
    syncKeepAliveGateway(activeServer()?.base)
  },

  upsertServer(
    input: { id?: string; name?: string; base: string; entryPath?: string },
    makeActive = true,
    options: { deferRefresh?: boolean } = {},
  ): ServerEntry {
    // 切服务器的判据是 identity（id + base），不是「有没有传 makeActive」：
    // 同一个 id 改了地址，也是换了一台网关，旧的会话不能留着。
    const previousIdentity = serverIdentity()
    const prevIdentity = previousIdentity
    const entry = saveServer(input)
    if (makeActive) {
      setActiveServer(entry.id)
    }
    const nextServer = activeServer()
    const nextIdentity = serverIdentity()
    const targetChanged = nextIdentity !== prevIdentity
    if (makeActive || targetChanged) {
      syncNetworkTarget(nextIdentity, Boolean(nextServer?.base))
    }
    if (targetChanged) {
      keysMutationSeq += 1
      resetMobilePageCache()
      resetMobileFingerprintStore()
    }
    const identityChanged = makeActive && serverIdentity() !== previousIdentity
    patchState({
      ...profilesResetPatch(),
      server: nextServer,
      servers: listServers(),
      ...(makeActive || targetChanged
        ? {
            sessionError: '',
            authLost: null,
            mobileUpdate: null,
            ...(targetChanged ? { gatewayUpdate: null, pluginUpdateCount: 0 } : {}),
          }
        : {}),
      // 旧网关的会话属于旧网关：切到新地址后不能继续拿它去判「有没有管理员会话」。
      ...(identityChanged || targetChanged ? { session: null } : {}),
      ...(targetChanged
        ? {
            keysData: null,
            revision: state.revision + 1,
          }
        : {}),
    })
    if ((makeActive || targetChanged) && !(makeActive && options.deferRefresh)) {
      void store.refresh(true)
      syncKeepAliveGateway(activeServer()?.base)
    } else if (makeActive) {
      // `deferRefresh` 是调用方明确要求「先只落地址、不发会话请求」：把这台地址
      // 记成已处理，App 的 `[server.base]` effect 就不会再补一条（以前 defer 只管
      // 得住 store 自己，管不住 effect，等于没 defer）。登录成功后由 AuthGateView
      // 显式 `store.refresh(true)` 统一补上。
      refreshedBase = entry.base.trim()
    }
    return entry
  },

  deleteServer(id: string): void {
    removeServer(id)
    keysMutationSeq += 1
    resetMobilePageCache()
    resetMobileFingerprintStore()
    syncNetworkTarget(serverIdentity(), Boolean(activeServer()?.base))
    patchState({
      ...profilesResetPatch(),
      server: activeServer(),
      servers: listServers(),
      session: null,
      keysData: null,
      sessionError: '',
      authLost: null,
      mobileUpdate: null,
      gatewayUpdate: null,
      pluginUpdateCount: 0,
    })
    if (activeServer()) {
      void store.refresh(true)
      return
    }
    // 服务器删光后没有任何可用的接入点：清掉「等地址」的中间态，回二选一。
    // 否则 `packaged && setupPending` 会把人留在地址表单里（M-01 的死角）。
    markSetupPending(false)
    openModePicker()
  },

  clearCredentials(): void {
    clearPanelAuth()
    storeApiKey('')
    keysMutationSeq += 1
    resetMobilePageCache()
    resetMobileFingerprintStore()
    patchState({
      authLost: 'login',
      // 与 `setAuthLost` 同一条理由：登录页是没有层级的整页，覆盖层必须先卸掉。
      sheet: null,
      session: null,
      keysData: null,
    })
  },

  /**
   * 打开首装向导。`preset` 只指定起始形态（首装页「用本机网关」→ local），
   * 不改变向导本身的三个选项 —— 用户仍可在里面改。
   */
  openProfileWizard(preset?: 'local' | 'gateway'): void {
    patchState({
      profileWizardOpen: true,
      ...(preset ? { profileWizardPreset: preset } : {}),
    })
  },

  closeProfileWizard(): void {
    if (!state.profileWizardOpen && !state.profileWizardPreset) return
    patchState({ profileWizardOpen: false, profileWizardPreset: null })
  },

  /** 用户手动换过形态：清掉预置，免得登录回来重挂向导时又被掰回 local。 */
  clearProfileWizardPreset(): void {
    if (!state.profileWizardPreset) return
    patchState({ profileWizardPreset: null })
  },

  /**
   * 记下「本机接入还差一次登录」。
   *
   * 建档（`POST /api/profiles`）要管理面板会话，无凭据时必 401；把人先送去登录，
   * 回来再续跑，比先 401 再重来一遍少一道「向导重挂、形态重置、档案仍为空」的循环。
   */
  queuePendingLocalProfile(pending: PendingLocalProfile): void {
    patchState({ pendingLocalProfile: pending })
  },

  clearPendingLocalProfile(): void {
    if (!state.pendingLocalProfile) return
    patchState({ pendingLocalProfile: null })
  },

  /**
   * 取消登录 = 放弃这次本机接入：回滚向导临时写入的地址，回到二选一。
   * 用户原有的服务器（不是这台临时地址）保持不动。
   */
  cancelPendingLocalProfile(): void {
    const pending = state.pendingLocalProfile
    if (!pending) {
      store.closeAuth()
      return
    }
    patchState({ pendingLocalProfile: null, authPrompt: false, sheet: null })
    if (activeServer()?.id === pending.serverId) {
      removeServer(pending.serverId)
      syncNetworkTarget(serverIdentity(), Boolean(activeServer()?.base))
      patchState({
        ...profilesResetPatch(),
        server: activeServer(),
        servers: listServers(),
        session: null,
        sessionError: '',
        authLost: null,
        mobileUpdate: null,
      })
      if (activeServer()) void store.refresh(true)
    }
    markSetupPending(false)
    openModePicker()
  },

  /**
   * 登录页的「关闭 / 返回」：有待续跑的本机接入就整段取消（否则留着状态，
   * 下次登录会被意外续上），没有就只是关掉这层覆盖。
   */
  dismissAuth(): void {
    if (state.pendingLocalProfile) {
      store.cancelPendingLocalProfile()
      return
    }
    store.closeAuth()
  },

  /**
   * App 的 `[server.base]` effect 专用：同一个地址只补一次刷新。
   *
   * 地址变更的正常路径（切服务器 / 写入服务器 / 删除服务器）都自己刷新；`deferRefresh`
   * 写入还会把地址记成已处理（见 `upsertServer`），所以 effect 实际只剩冷启动与
   * 「地址被别处改掉」。真补这一刀时，没有本机凭据的会话请求是 quiet 的（见
   * `refresh`），不会把可取消的登录顶成硬门禁。
   */
  refreshServerIfNeeded(): void {
    const base = (state.server?.base || '').trim()
    if (!base || base === refreshedBase) return
    void store.refresh(true)
  },

  /**
   * 读一次接入档案。空列表是合法状态（首装），由 App 据此进向导；
   * 失败不抛给调用方 —— 这条接口读不到时界面照常可用，只是没有向导与切换入口。
   *
   * 超时（8s）由 `fetchProfiles` 兜住，这里不重复计时：否则 loading 会永久停在
   * 请求回来之前，而请求本身永远不会回来。
   */
  async refreshProfiles(): Promise<void> {
    const srv = activeServer()
    const identity = serverIdentity()
    if (!srv || !srv.base) {
      patchState(profilesResetPatch())
      return
    }
    // 服务器换过之后立刻丢弃上一台的档案：新服务器还在读的那段时间里，
    // 界面不能继续显示旧服务器的那批记录（「串台」）。
    if (state.profilesIdentity !== identity) {
      patchState(profilesResetPatch(identity, 'loading'))
    } else {
      patchState({ profilesStatus: 'loading', profilesError: '' })
    }
    try {
      const payload = await fetchProfiles()
      if (serverIdentity() !== identity) return
      const list = Array.isArray(payload?.profiles) ? payload.profiles : []
      if (list.length > 0) markProfileGateCompleted(true)
      patchState({
        profiles: list,
        profilesActiveId: payload?.activeId || '',
        profilesStatus: 'ready',
        profilesError: '',
        profilesIdentity: identity,
      })
    } catch (error) {
      if (serverIdentity() !== identity) return
      patchState({
        profilesStatus: 'error',
        profilesError: error instanceof Error ? error.message : String(error),
      })
    }
  },

  async refresh(force = false): Promise<void> {
    const srv = activeServer()
    if (!srv || !srv.base) {
      refreshedBase = ''
      syncNetworkTarget('', false)
      patchState({
        ...profilesResetPatch(),
        server: null,
        servers: listServers(),
        session: null,
        loading: false,
        sessionError: '',
      })
      return
    }
    // ── 冷启动那一刀：先确认本机网关真在跑，再打 /api/session ────────────
    // 网关没起来时这条会话请求只会得到连接失败，界面就成了「无法连接网关」。
    // 这里 `await` 到有结论（跑起来 / 判定不该跑 / 失败并记原因）才往下走；
    // 失败也不会抛（见 `runLocalGatewayAutoStart`），把它当成一次普通的连接
    // 失败交给后面的 `/api/session` 去报，登录页不参与这件事。
    // 一秒都不到就返回的三条短路：并发闸、阶段不是 idle、判据不成立。
    await ensureLocalGatewayOnBoot()
    if (refreshAbort) {
      if (!force) return
      refreshAbort.abort()
    }
    const controller = new AbortController()
    refreshAbort = controller
    // 记账放在发起处：同一地址后续再被 App 的 effect 问一次时，这里已经有主了。
    refreshedBase = srv.base.trim()
    const identity = serverIdentity()
    syncNetworkTarget(identity, true)
    if (!isNetworkEverConnected()) {
      beginInitialConnecting(identity)
    }

    const hadSession = Boolean(state.session)
    const hadError = Boolean(state.sessionError)
    const refreshStartedAt = Date.now()
    const cachedIcons = state.session?.providerIcons
    const iconsRev = cachedIcons ? state.session?.providerIconsRev : undefined

    patchState({
      loading: true,
      ...(force ? { sessionError: '' } : {}),
    })

    try {
      // 没有任何本机凭据时，401 只说明「还没登录」，不是凭证失守：quiet 让这条
      // 读只落 sessionError，不触发 authLost 硬门禁。同一请求在同源浏览器里
      // 仍会带上 cookie 会话，冷启动该读到的内容一样能读到。
      const payload = await fetchSession(controller.signal, {
        accountsIndex: true,
        iconsRev,
        quiet: !hasStoredCredential(),
      })
      if (serverIdentity() !== identity) return
      const mergedPayload: SessionPayload =
        payload.providerIconsUnchanged && cachedIcons
          ? {
              ...payload,
              providerIcons: cachedIcons,
              providerIconsRev: payload.providerIconsRev || iconsRev,
            }
          : payload
      syncProviderLabels(mergedPayload.accounts?.providers)
      if (Array.isArray(mergedPayload.models)) {
        syncProviderLabels(
          mergedPayload.models
            .filter(item => item?.provider && item?.providerLabel)
            .map(item => ({ provider: item.provider, providerLabel: item.providerLabel })),
        )
      }
      if (hadSession || hadError) {
        markMobilePageCacheStale(refreshStartedAt)
      }
      patchState({
        session: mergedPayload,
        loading: false,
        sessionError: '',
        authLost: null,
        ...(hadSession || hadError
          ? { revision: state.revision + 1, refreshSeq: state.refreshSeq + 1 }
          : {}),
      })
      // 会话就绪即读接入档案：首装（空列表）要进向导，已配置的要在设置里列出来。
      // 放在这里而不是 App 的 effect 里，是因为登录 / 切服务器 / 重连都会走 refresh，
      // 一处挂上就覆盖了全部入口。
      // 只有真凭据才读：首装向导里刚把地址落库、还没登录也没填 Key 时，这条
      // 请求必然 401；即便 `fetchProfiles` 已经 quiet，也没必要白打一条。
      if (hasStoredCredential()) void store.refreshProfiles()
      // 会话已经打通，把当前网关地址交给 iOS：watchdog 心跳只有在
      // UserDefaults 里有 gatewayBase 时才起得来。失败只 warning，不影响刷新。
      syncKeepAliveGateway(srv.base)
      scheduleMobilePreload(identity)
      void fetchGatewayConfig(controller.signal)
        .then(cfg => {
          if (serverIdentity() !== identity || controller.signal.aborted) return
          if (syncGatewayLocale(cfg?.locale)) {
            patchState({
              gatewayLocale: getGatewayLocale(),
            })
          }
        })
        .catch(() => {})
      void fetchCustomProviders(controller.signal)
        .then(res => {
          if (serverIdentity() !== identity || controller.signal.aborted) return
          if (syncProviderLabels(res?.providers)) {
            patchState({})
          }
        })
        .catch(() => {})
      void apiCall<import('../../../ui-shared/plugins').PluginsPayload>(
        '/api/plugins?scope=installed&icons=url',
        { signal: controller.signal },
      )
        .then(res => {
          if (serverIdentity() !== identity || controller.signal.aborted) return
          const changedPacks = syncProviderLabels(res?.packs)
          const changedScripts = syncProviderLabels(res?.scripts?.packages)
          const nextCount = countUpdatableFromPluginsPayload(res)
          if (changedPacks || changedScripts || nextCount !== state.pluginUpdateCount) {
            patchState({ pluginUpdateCount: nextCount })
          }
        })
        .catch(() => {})
      void getCachedGatewayUpdate(controller.signal)
        .then(info => {
          if (serverIdentity() !== identity || controller.signal.aborted || !info) return
          patchState({ gatewayUpdate: info })
        })
        .catch(() => {})
      if (state.packaged) {
        void getCachedMobileUpdate(controller.signal)
          .then(info => {
            if (serverIdentity() !== identity || controller.signal.aborted || !info) return
            patchState({ mobileUpdate: info })
          })
          .catch(() => {
            if (serverIdentity() === identity && !controller.signal.aborted) patchState({ mobileUpdate: null })
          })
      }
    } catch (error) {
      if (controller.signal.aborted || serverIdentity() !== identity) return
      const message = error instanceof Error ? error.message : String(error)
      patchState({
        loading: false,
        sessionError: message,
        ...(hadSession || hadError ? { revision: state.revision + 1 } : {}),
      })
    } finally {
      if (refreshAbort === controller) {
        refreshAbort = null
      }
    }
  },
}

setAuthLostHandler(mode => {
  store.setAuthLost(mode)
})

configurePageCacheBridge({
  getNavTabs: () => state.navTabs,
  isAuthLost: () => Boolean(state.authLost),
  getKeysData: () => state.keysData,
  getKeysMutationSeq: () => keysMutationSeq,
  setKeysData: (keysData, options) => store.setKeysData(keysData, options),
})

setNetworkHandlers({
  onToast: text => store.toast(text, 'success'),
  onReconnect: () => {
    if (!state.authLost) void store.refresh(true)
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('wb:mobile-reconnected'))
    }
  },
})

if (typeof window !== 'undefined') {
  const media = window.matchMedia?.('(prefers-color-scheme: dark)')
  media?.addEventListener?.('change', () => {
    if (state.theme === 'system') {
      const resolvedDark = computeDark('system')
      applyDomTheme(resolvedDark)
      patchState({ resolvedDark })
    }
  })

  window.addEventListener(UNITS_EVENT, () => {
    const unitsPref = getUnitsPreference()
    const gatewayLocale = getGatewayLocale()
    if (unitsPref !== state.unitsPref || gatewayLocale !== state.gatewayLocale) {
      patchState({ unitsPref, gatewayLocale })
    }
  })

  window.addEventListener('wb:management-session-changed', () => {
    store.syncServers()
  })

  // 监听软键盘开合：触碰输入框瞬间先零延迟隐藏底栏（不移动输入框本身），真正聚焦后收紧输入区底距
  let blurTimer: ReturnType<typeof setTimeout> | null = null
  let prehideTimer: ReturnType<typeof setTimeout> | null = null
  let maxViewportHeight = window.innerHeight
  let nativeKeyboardOpen = false

  const isTextInput = (el: EventTarget | null): boolean => {
    if (!(el instanceof HTMLElement)) return false
    return isEditableTarget(el)
  }

  const setDockPrehide = (hide: boolean) => {
    if (prehideTimer) {
      clearTimeout(prehideTimer)
      prehideTimer = null
    }
    document.documentElement.classList.toggle('dock-prehide', hide)
  }

  // A2A-KEYBOARD-OVERLAP-FIX：把键盘实际高度写进 CSS 变量 --fc-keyboard-height，
  // 供 flclash-controls.css 的 .keyboard-open .fc-sheet-panel 抬升 bottom-sheet 用。
  // 两条来源：① visualViewport 收缩量（键盘压缩视口的 WebView）；
  // ② body 压缩量（capacitor.config.ts plugins.Keyboard.resize: 'body' 时
  //    Capacitor 只缩 body、视口不变，visualViewport 看不出键盘高度）。
  // A2A-KEYBOARD-SCROLL-FIX：改走 keyboard-shift.ts 的 computeKeyboardHeight ——
  // 它同样先看 visualViewport、再回落 body 压缩量，但**不再减 visualViewport.offsetTop**
  // （WebKit 为露出输入框把可见区上移时 offsetTop > 0，减掉会把键盘高度算小）。
  const readKeyboardHeight = () =>
    computeKeyboardHeight({
      layoutHeight: window.innerHeight,
      visualHeight: window.visualViewport ? window.visualViewport.height : undefined,
      docClientHeight: document.documentElement.clientHeight,
      bodyClientHeight: document.body?.clientHeight ?? 0,
    })

  const updateKeyboardHeight = () => {
    const kb = readKeyboardHeight()
    document.documentElement.style.setProperty('--fc-keyboard-height', `${kb}px`)
    // iOS Capacitor `resize:'body'`：visualViewport 没缩（webView 视口不缩），键盘
    // 高度来自 body 压缩量 —— body 压缩会把 #root 里的 .fc-app-shell 一起缩到
    // 键盘上方，此时常规页面不需要再补 padding（见 flclash.css 的
    // :not(.keyboard-body-resize) 规则）；fixed 覆盖层不受影响，仍按变量补。
    const vv = window.visualViewport
    const bodyResized = kb > 0 && (!vv || vv.height >= window.innerHeight - 1)
    document.documentElement.classList.toggle('keyboard-body-resize', bodyResized)
    return kb
  }

  // A2A-KEYBOARD-SCROLL-FIX：键盘弹起 / 聚焦输入框后，把这个输入框滚到「键盘
  // 上沿之上的可见区」。固定定位的容器（bottom-sheet 的 .fc-sheet-backdrop、
  // 整屏 fixed 覆盖层的 .fc-app-shell）不随 WKWebView 的原生页面滚动移动，
  // 只能自己滚动最近的可滚动祖先（.fc-sheet-body / .fc-scroll-body / 聊天记录
  // 列表等）。容器底部已由 CSS 按 --fc-keyboard-height 加了可滚动余量。
  const isScrollableNode = (node: HTMLElement): boolean => {
    if (node.scrollHeight <= node.clientHeight + 1) return false
    const overflowY = window.getComputedStyle(node).overflowY
    return overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay'
  }

  const ensureFocusedVisible = () => {
    const active = document.activeElement
    if (!(active instanceof HTMLElement) || !isTextInput(active)) return
    const rect = active.getBoundingClientRect()
    if (rect.width === 0 && rect.height === 0) return
    const host = findScrollableAncestor<HTMLElement>(active.parentElement, isScrollableNode)
    if (!host) return
    const vv = window.visualViewport
    // iOS resize:'body' 时 visualViewport 不缩（webView 视口不缩、只改 body 高度），
    // 所以可见下沿要取「visualViewport 收缩后的下沿」与「layoutHeight - 键盘高度」
    // 二者较小值；见 keyboard-shift.ts 的 computeVisibleBand。
    const band = computeVisibleBand({
      layoutHeight: window.innerHeight,
      visualHeight: vv ? vv.height : undefined,
      visualOffsetTop: vv ? vv.offsetTop : undefined,
      keyboardHeight: readKeyboardHeight(),
    })
    const hostRect = host.getBoundingClientRect()
    const delta = computeScrollIntoViewDelta({
      elTop: rect.top,
      elBottom: rect.bottom,
      containerTop: hostRect.top,
      containerBottom: hostRect.bottom,
      viewportTop: band.top,
      viewportBottom: band.bottom,
      scrollTop: host.scrollTop,
      scrollHeight: host.scrollHeight,
      clientHeight: host.clientHeight,
      padding: FOCUS_SCROLL_PADDING,
    })
    if (delta !== 0) host.scrollTop += delta
  }

  let scrollRaf = 0
  const focusScrollTimers = new Set<ReturnType<typeof setTimeout>>()
  const cancelFocusScroll = () => {
    if (scrollRaf) {
      cancelAnimationFrame(scrollRaf)
      scrollRaf = 0
    }
    for (const timer of focusScrollTimers) clearTimeout(timer)
    focusScrollTimers.clear()
  }
  // 重新读键盘高度（写 --fc-keyboard-height）并让聚焦输入框保持可见。
  // iOS `resize:'body'` 的 Capacitor Keyboard 是**在动画结束后才把
  // document.body.style.height 改成 screenHeight - keyboardHeight**（见
  // @capacitor/keyboard Keyboard.m 的 setKeyboardHeight:delay: → _updateFrame），
  // 而且 window.resize / visualViewport.resize 都不会因此触发，所以必须按时间点
  // 重读，不能只在 keyboardWillShow 那一刻算一次。
  const refreshKeyboardLayout = () => {
    if (!document.documentElement.classList.contains('keyboard-open')) return
    updateKeyboardHeight()
    ensureFocusedVisible()
  }

  // 键盘弹起有一段动画（iOS ~250ms）、抽屉抬升也有 transition，所以在若干
  // 时间点各补一次，确保最终落点仍在可见区且 --fc-keyboard-height 是最新值。
  const scheduleEnsureFocusedVisible = (delays: readonly number[] = [0, 60, 150, 320, 600]) => {
    cancelFocusScroll()
    scrollRaf = requestAnimationFrame(() => {
      scrollRaf = 0
      refreshKeyboardLayout()
    })
    for (const delay of delays) {
      const timer = setTimeout(() => {
        focusScrollTimers.delete(timer)
        refreshKeyboardLayout()
      }, delay)
      focusScrollTimers.add(timer)
    }
  }

  const setKeyboardOpen = (open: boolean) => {
    if (blurTimer) {
      clearTimeout(blurTimer)
      blurTimer = null
    }
    if (!open) setDockPrehide(false)
    document.documentElement.classList.toggle('keyboard-open', open)
    if (open) {
      updateKeyboardHeight()
      scheduleEnsureFocusedVisible()
    } else {
      cancelFocusScroll()
      document.documentElement.style.setProperty('--fc-keyboard-height', '0px')
      document.documentElement.classList.remove('keyboard-body-resize')
    }
  }

  document.addEventListener(
    'pointerdown',
    ev => {
      if (isTextInput(ev.target)) {
        // 只隐藏底栏而不改变输入框坐标，确保手指抬起能精准触发聚焦
        setDockPrehide(true)
        prehideTimer = setTimeout(() => {
          if (!nativeKeyboardOpen && !isTextInput(document.activeElement)) {
            setDockPrehide(false)
          }
        }, 420)
      }
    },
    true,
  )

  document.addEventListener('focusin', ev => {
    if (isTextInput(ev.target)) {
      setDockPrehide(true)
      setKeyboardOpen(true)
      scheduleEnsureFocusedVisible()
    }
  })

  document.addEventListener('focusout', () => {
    if (blurTimer) clearTimeout(blurTimer)
    blurTimer = setTimeout(() => {
      if (!nativeKeyboardOpen && !isTextInput(document.activeElement)) {
        setKeyboardOpen(false)
      }
    }, 60)
  })

  window.addEventListener('keyboardWillShow', () => {
    nativeKeyboardOpen = true
    setKeyboardOpen(true)
  })
  window.addEventListener('keyboardDidShow', () => {
    nativeKeyboardOpen = true
    setKeyboardOpen(true)
    scheduleEnsureFocusedVisible()
  })
  window.addEventListener('keyboardWillHide', () => {
    nativeKeyboardOpen = false
    setKeyboardOpen(false)
  })
  window.addEventListener('keyboardDidHide', () => {
    nativeKeyboardOpen = false
    setKeyboardOpen(false)
  })

  const checkHeightResize = () => {
    updateKeyboardHeight()
    const h = window.visualViewport?.height ?? window.innerHeight
    if (!nativeKeyboardOpen && !isTextInput(document.activeElement) && h > maxViewportHeight) {
      maxViewportHeight = h
    }
    if (maxViewportHeight > 0 && h < maxViewportHeight * 0.78) {
      nativeKeyboardOpen = true
      setKeyboardOpen(true)
    } else if (maxViewportHeight > 0 && h >= maxViewportHeight * 0.92 && nativeKeyboardOpen) {
      nativeKeyboardOpen = false
      setKeyboardOpen(false)
    } else if (document.documentElement.classList.contains('keyboard-open')) {
      // 键盘高度变化（候选词条 / 回车键切换 / 键盘动画中）时要重新对齐可见区。
      scheduleEnsureFocusedVisible([0, 80])
    }
  }
  window.addEventListener('resize', checkHeightResize)
  window.visualViewport?.addEventListener('resize', checkHeightResize)
}

export function useStore(): AppState {
  return useSyncExternalStore(store.subscribe, store.getState, store.getState)
}
