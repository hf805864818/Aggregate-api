import { useSyncExternalStore } from 'react'
import {
  fetchCustomProviders,
  fetchGatewayConfig,
  type Account,
  type GatewayKey,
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
import { fetchProfiles, type ProfileEntry } from './profiles'
import {
  beginInitialConnecting,
  isNetworkEverConnected,
  setNetworkHandlers,
  syncNetworkTarget,
} from './network'
import { getCachedMobileUpdate, type MobileUpdateInfo } from './updater'
import { markSetupPending, openModePicker } from './onboarding'
import {
  activeServer,
  isPackaged,
  listServers,
  removeServer,
  saveServer,
  serverIdentity,
  setActiveServer,
  type ServerEntry,
} from './servers'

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
  | { kind: 'add-account'; defaultProvider?: string }
  | { kind: 'account-detail'; account: Account }
  | { kind: 'model-test'; model: ManageModel }
  | { kind: 'model-mappings' }
  | { kind: 'key-editor'; item?: GatewayKey }
  | { kind: 'requests' }
  | { kind: 'logs' }
  | { kind: 'forwarding-config' }
  | { kind: 'usage-schedule' }
  | { kind: 'nav-customizer' }
  | { kind: 'password' }
  | { kind: 'notifications' }
  | { kind: 'oauth' }
  | { kind: 'pricing'; provider?: string; model?: string; pricing?: import('./pricing').ModelPricingInfo | null }
  // 插件商店是整屏覆盖层（列表 → 详情两级），不是底部抽屉：这里只登记「开没开」，
  // 列表与详情的选中态留在这个组件内部，按 esc/返回逐级退出。
  | { kind: 'plugin-store' }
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
  toasts: ToastItem[]
  revision: number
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
  toasts: [],
  revision: 0,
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

export const store = {
  getState(): AppState {
    return state
  },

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

  setAuthLost(authLost: 'login' | 'key' | null): void {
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

  selectServer(id: string): void {
    setActiveServer(id)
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
    void store.refresh(true)
    syncKeepAliveGateway(activeServer()?.base)
  },

  /**
   * 写入（或更新）一台服务器并可选地设为当前。
   *
   * `deferRefresh` 给首装「本机接入」用：那一阶段还没有管理面板会话，立刻刷新会
   * 先撞 401 被弹去整页登录拦截，把向导里可取消的登录压掉。此时只落地址、不发起
   * 会话请求（App 的 `[server.base]` effect 也跳过），等登录成功后再统一刷新。
   */
  upsertServer(
    input: { id?: string; name?: string; base: string },
    makeActive = true,
    options: { deferRefresh?: boolean } = {},
  ): ServerEntry {
    // 切服务器的判据是 identity（id + base），不是「有没有传 makeActive」：
    // 同一个 id 改了地址，也是换了一台网关，旧的会话不能留着。
    const previousIdentity = serverIdentity()
    const entry = saveServer(input)
    if (makeActive) {
      setActiveServer(entry.id)
      syncNetworkTarget(serverIdentity(), Boolean(activeServer()?.base))
    }
    const identityChanged = makeActive && serverIdentity() !== previousIdentity
    patchState({
      ...profilesResetPatch(),
      server: activeServer(),
      servers: listServers(),
      // 旧网关的会话属于旧网关：切到新地址后不能继续拿它去判「有没有管理员会话」。
      // `selectServer` 一直清这两个字段，`upsertServer` 漏了，于是切到本机后
      // `ProfileSettingsSection` 的 `!session` 判断仍按旧网关的结果走。
      ...(identityChanged ? { session: null } : {}),
      sessionError: '',
      authLost: null,
      ...(makeActive ? { mobileUpdate: null } : {}),
    })
    if (makeActive && !options.deferRefresh) {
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
    patchState({
      authLost: 'login',
      session: null,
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

    patchState({
      loading: true,
      ...(force ? { sessionError: '' } : {}),
    })

    try {
      // 没有任何本机凭据时，401 只说明「还没登录」，不是凭证失守：quiet 让这条
      // 读只落 sessionError，不触发 authLost 硬门禁。同一请求在同源浏览器里
      // 仍会带上 cookie 会话，冷启动该读到的内容一样能读到。
      const payload = await apiCall<SessionPayload>('/api/session', {
        signal: controller.signal,
        quiet: !hasStoredCredential(),
      })
      if (serverIdentity() !== identity) return
      syncProviderLabels(payload.accounts?.providers)
      patchState({
        session: payload,
        loading: false,
        sessionError: '',
        authLost: null,
        revision: state.revision + 1,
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
      void fetchGatewayConfig(controller.signal)
        .then(cfg => {
          if (serverIdentity() !== identity || controller.signal.aborted) return
          if (syncGatewayLocale(cfg?.locale)) {
            patchState({
              gatewayLocale: getGatewayLocale(),
              revision: state.revision + 1,
            })
          }
        })
        .catch(() => {})
      void fetchCustomProviders(controller.signal)
        .then(res => {
          if (serverIdentity() !== identity || controller.signal.aborted) return
          if (syncProviderLabels(res?.providers)) {
            patchState({ revision: state.revision + 1 })
          }
        })
        .catch(() => {})
      if (state.packaged) {
        void getCachedMobileUpdate(controller.signal)
          .then(info => {
            if (serverIdentity() !== identity || controller.signal.aborted || !info) return
            patchState({ mobileUpdate: info })
          })
          .catch(() => {})
      }
    } catch (error) {
      if (controller.signal.aborted || serverIdentity() !== identity) return
      const message = error instanceof Error ? error.message : String(error)
      patchState({
        loading: false,
        sessionError: message,
        revision: state.revision + 1,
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
    if (el.isContentEditable) return true
    if (el.tagName === 'TEXTAREA') return true
    if (el.tagName === 'INPUT') {
      const type = (el as HTMLInputElement).type.toLowerCase()
      return !['button', 'submit', 'reset', 'checkbox', 'radio', 'range', 'file', 'color'].includes(
        type,
      )
    }
    return false
  }

  const setDockPrehide = (hide: boolean) => {
    if (prehideTimer) {
      clearTimeout(prehideTimer)
      prehideTimer = null
    }
    document.documentElement.classList.toggle('dock-prehide', hide)
  }

  const setKeyboardOpen = (open: boolean) => {
    if (blurTimer) {
      clearTimeout(blurTimer)
      blurTimer = null
    }
    if (!open) setDockPrehide(false)
    document.documentElement.classList.toggle('keyboard-open', open)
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
    }
  }
  window.addEventListener('resize', checkHeightResize)
  window.visualViewport?.addEventListener('resize', checkHeightResize)
}

export function useStore(): AppState {
  return useSyncExternalStore(store.subscribe, store.getState, store.getState)
}
