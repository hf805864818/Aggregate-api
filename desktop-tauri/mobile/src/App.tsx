import { useEffect, useState } from 'react'
import { t } from './core/i18n'
import { isProfileGateCompleted, isSetupPending, markSetupPending, openModePicker, useOnboarding } from './core/onboarding'
import { runBackHandler, store, useStore } from './core/store'
import { hasCookieSession, hasStoredCredential } from './core/client'
import { ConnectionBanner } from './ui/ConnectionBanner'
import { ProfileHintBanner } from './ui/ProfileHintBanner'
import { CommonCard, NavigationDock, ToastHost } from './ui/components'
import { AccountDetailSheet } from './views/AccountSheets'
import { AccountsBatchSheet } from './views/AccountsBatchSheet'
import { AccountsGroupSettingsSheet, AccountsGroupsSheet } from './views/accounts-groups'
import { AccountsTransferSheet } from './views/accounts-transfer-sheet'
import { AddAccountSheet } from './views/CheckinAndAddSheets'
import { AccountsView } from './views/AccountsView'
import { AuthGateView, ServerSetupView } from './views/AuthView'
import { ChatView } from './views/ChatView'
import { CheckinView } from './views/CheckinView'
import { DashboardView } from './views/DashboardView'
import { KeyEditorSheet, ModelMappingSheet } from './views/ForwardingSheets'
import { KeyCcSwitchSheet } from './views/KeyCcSwitchSheet'
import { DocsView } from './views/DocsView'
import { SystemInfoView } from './views/SystemInfoView'
import { ModelConfigSheet } from './views/models-config-sheet'
import { ModelsFetchSheet } from './views/models-fetch-sheet'
import { ModelsProviderSheet } from './views/models-provider-sheet'
import { ModelTestSheet } from './views/models-test-sheet'
import { MobileBatchFingerprintSheet } from './views/MobileBatchFingerprintSheet'
import { KeysView } from './views/KeysView'
import { ModelFingerprintSheet } from './views/models-fingerprint'
import { ModelsView } from './views/ModelsView'
import { NavCustomizerSheet } from './views/NavCustomizerSheet'
import { ProfileOnboardingView } from './views/ProfileOnboardingView'
import { ModePickerView } from './views/ModePickerView'
import { RoutingView } from './views/RoutingView'
import { RoutingTraceSheet } from './views/RoutingTraceSheet'
import { ScheduledView } from './views/ScheduledView'
import {
  ForwardingConfigSheet,
  LogsSheet,
  PasswordSheet,
  RequestsSheet,
  ServersSheet,
} from './views/SettingsSheets'
import { ClientIdentificationSheet } from './views/ClientIdentificationSheet'
import { GatewayAdvancedSheet } from './views/GatewayAdvancedSheet'
import { PromptRulesSheet } from './views/PromptRulesSheet'
import { ReportSheet } from './views/ReportSheet'
import { ProxiesSheet } from './views/ProxiesSheet'
import { PrivacySheet } from './views/PrivacySheet'
import { SanitizeSheet } from './views/SanitizeSheet'
import { DataSettingsSheet } from './views/DataSettingsSheet'
import { NotificationSheet } from './views/NotificationSheet'
import { OauthSheet } from './views/OauthSheet'
import { PluginStoreView } from './views/PluginStoreView'
import { AgentConfigView } from './views/agent-config-view'
import { hasPanelSession, resolveCanWrite } from './core/plugin-store'
import {
  PluginBunRuntimeSheet,
  PluginCapacitySheet,
  PluginCheckPlanSheet,
  PluginProxySheet,
} from './views/PluginSettingsSheets'
import { PluginUpdatesSheet } from './views/PluginUpdatesSheet'
import { PricingSheet } from './views/PricingSheet'
import { UsageScheduleSheet } from './views/UsageScheduleSheet'
import { SettingsView } from './views/SettingsView'
import { ToolsView } from './views/ToolsView'
import { MobileClaimVerificationNotice } from './views/MobileClaimVerificationNotice'
import { MobileTaskCaptchaNotice } from './views/MobileTaskCaptchaNotice'
import {
  AboutLinksSheet,
  AdminAccountSheet,
  BrandingSheet,
  CaptchaSheet,
  ProviderDocsSheet,
} from './views/settings-misc-sheets'

function ActiveSheetHost() {
  const { sheet } = useStore()
  /**
   * 插件设置弹层的写权限，与设置页 `canWritePluginSettings` 同一判据：
   * 面板会话或 `role=admin` 的 Key（`resolveCanWrite` 带 60 秒缓存）。
   * 先按「有面板会话」画，探测回来再解锁；弹层自身的读 403 仍由锁定态兜底。
   */
  const [canWritePluginSettings, setCanWritePluginSettings] = useState(hasPanelSession())
  useEffect(() => {
    if (!sheet || !sheet.kind.startsWith('plugin-')) return
    let alive = true
    void resolveCanWrite()
      .then(next => {
        if (alive) setCanWritePluginSettings(next)
      })
      .catch(() => {
        if (alive) setCanWritePluginSettings(hasPanelSession())
      })
    return () => {
      alive = false
    }
  }, [sheet])
  if (!sheet) return null
  const close = () => store.closeSheet()

  switch (sheet.kind) {
    case 'servers':
      return <ServersSheet onClose={close} />
    case 'nav-customizer':
      return <NavCustomizerSheet onClose={close} />
    case 'add-account':
      return (
        <AddAccountSheet
          defaultProvider={sheet.defaultProvider}
          initialTab={sheet.initialTab}
          onClose={close}
        />
      )
    case 'account-detail':
      return (
        <AccountDetailSheet
          account={sheet.account}
          initialQuotaTab={sheet.initialQuotaTab}
          onClose={close}
        />
      )
    case 'accounts-batch':
      return (
        <AccountsBatchSheet
          accounts={sheet.accounts}
          allAccounts={sheet.allAccounts}
          onClose={close}
        />
      )
    case 'accounts-groups':
      return <AccountsGroupsSheet onClose={close} />
    case 'accounts-group-settings':
      return (
        <AccountsGroupSettingsSheet
          provider={sheet.provider}
          label={sheet.label}
          onClose={close}
        />
      )
    case 'accounts-transfer':
      return <AccountsTransferSheet onClose={close} />
    case 'model-test':
      return <ModelTestSheet model={sheet.model} onClose={close} />
    case 'model-config':
      return <ModelConfigSheet model={sheet.model} onClose={close} />
    case 'models-fetch':
      return <ModelsFetchSheet providerId={sheet.providerId} customProviderId={sheet.customProviderId} onClose={close} />
    case 'models-providers':
      return (
        <ModelsProviderSheet
          focus={sheet.focus}
          onSelectProvider={sheet.onSelectProvider}
          onClose={close}
        />
      )
    case 'model-fingerprint':
      return <ModelFingerprintSheet initialModel={sheet.model} models={sheet.models} onClose={close} />
    case 'model-batch-fingerprint':
      return <MobileBatchFingerprintSheet models={sheet.models} onClose={close} />
    case 'model-mappings':
      return <ModelMappingSheet onClose={close} />
    case 'key-editor':
      return <KeyEditorSheet item={sheet.item} onClose={close} />
    case 'key-cc-switch':
      return <KeyCcSwitchSheet item={sheet.item} onClose={close} />
    case 'docs':
      return <DocsView onClose={close} />
    case 'system-info':
      return <SystemInfoView onClose={close} />
    case 'requests':
      return <RequestsSheet onClose={close} />
    case 'routing-trace':
      return (
        <RoutingTraceSheet
          initial={sheet.request}
          onClose={() => {
            if (sheet.fromRequests) store.openSheet({ kind: 'requests' })
            else close()
          }}
        />
      )
    case 'logs':
      return <LogsSheet onClose={close} />
    case 'forwarding-config':
      return <ForwardingConfigSheet onClose={close} />
    case 'usage-schedule':
      return <UsageScheduleSheet onClose={close} />
    case 'client-identification':
      return <ClientIdentificationSheet onClose={close} />
    case 'gateway-advanced':
      return <GatewayAdvancedSheet onClose={close} />
    case 'prompt-rules':
      return <PromptRulesSheet onClose={close} />
    case 'report':
      return <ReportSheet onClose={close} />
    case 'privacy':
      return <PrivacySheet onClose={close} />
    case 'sanitize':
      return <SanitizeSheet onClose={close} />
    case 'data-settings':
      return <DataSettingsSheet onClose={close} />
    case 'proxies':
      return <ProxiesSheet onClose={close} />
    case 'captcha':
      return <CaptchaSheet onClose={close} />
    case 'branding':
      return <BrandingSheet onClose={close} />
    case 'admin-account':
      return <AdminAccountSheet onClose={close} />
    case 'provider-docs':
      return <ProviderDocsSheet onClose={close} />
    case 'about-links':
      return <AboutLinksSheet section={sheet.section} onClose={close} />
    case 'password':
      return <PasswordSheet onClose={close} />
    case 'notifications':
      return <NotificationSheet onClose={close} />
    case 'oauth':
      return <OauthSheet onClose={close} />
    case 'plugin-store':
      // 整屏覆盖层，不走 BottomSheet：商店是列表 → 详情两级，抽屉高度压不住。
      return <PluginStoreView onClose={close} />
    case 'agent-config':
      return <AgentConfigView onClose={close} />
    case 'mcp-skills':
      // 整屏覆盖层（同商店）：MCP & Skills 列表 → 详情 / 各配置面板。
      return <ToolsView onClose={close} />
    case 'plugin-check':
      return <PluginCheckPlanSheet editable={canWritePluginSettings} onClose={close} />
    case 'plugin-capacity':
      return <PluginCapacitySheet editable={canWritePluginSettings} onClose={close} />
    case 'plugin-proxy':
      return <PluginProxySheet editable={canWritePluginSettings} onClose={close} />
    case 'plugin-bun':
      return <PluginBunRuntimeSheet editable={canWritePluginSettings} onClose={close} />
    case 'plugin-updates':
      return <PluginUpdatesSheet onClose={close} />
    case 'pricing':
      return (
        <PricingSheet
          initialProvider={sheet.provider}
          initialModel={sheet.model}
          initialPricing={sheet.pricing}
          onClose={close}
        />
      )
    default:
      return null
  }
}

export function App() {
  const { tab, packaged, server, authLost, authPrompt, profiles, profilesStatus, profileWizardOpen } =
    useStore()
  const { modePicked, setupPending, pickerOpen } = useOnboarding()
  // A2A-CHAT-PAGE-KEEPALIVE-FIX：ChatView 的会话状态、流式请求和工具确认都保存在组件内部。
  // 离开对话页只隐藏、不卸载；首次进入对话页后才挂载，避免首屏为未用页面建立连接。
  const [chatMounted, setChatMounted] = useState(false)
  useEffect(() => {
    if (tab === 'chat') setChatMounted(true)
  }, [tab])
  // A2A-PANEL-FIX：仅网络模式做 Cookie 会话探测；探测期间展示空白壳，401 才进登录页。
  const [cookieChecked, setCookieChecked] = useState(false)
  const [cookieSession, setCookieSession] = useState<'checking' | 'authenticated' | 'unauthenticated' | 'unavailable'>('checking')
  const [cookieRetry, setCookieRetry] = useState(0)
  useEffect(() => {
    if (packaged) return
    const controller = new AbortController()
    setCookieSession('checking')
    void hasCookieSession(controller.signal).then(state => {
      if (!controller.signal.aborted) { setCookieSession(state); setCookieChecked(true) }
    })
    const probe = () => { if (!controller.signal.aborted) void hasCookieSession(controller.signal).then(state => { if (!controller.signal.aborted) setCookieSession(state) }) }
    const onChange = () => probe()
    window.addEventListener('wb:management-session-changed', onChange)
    window.addEventListener('online', probe)
    document.addEventListener('visibilitychange', probe)
    return () => {
      controller.abort()
      window.removeEventListener('wb:management-session-changed', onChange)
      window.removeEventListener('online', probe)
      document.removeEventListener('visibilitychange', probe)
    }
  }, [packaged, server?.base, cookieRetry, authLost])

  useEffect(() => {
    // 只补冷启动那一刀：切服务器 / 写服务器 / 删服务器都自己刷新过（defer 写入
    // 也会把地址记成已处理），这里再打一条同地址的 `/api/session` 只会和首装
    // 向导里的登录抢跑（见 store 的 `refreshServerIfNeeded`）。真补这一刀时，
    // 没有本机凭据的会话请求是 quiet 的，不会升级成 authLost 硬门禁。
    store.refreshServerIfNeeded()
  }, [server?.base])

  useEffect(() => {
    const cap = (
      window as Window & {
        Capacitor?: {
          Plugins?: {
            App?: {
              addListener?: (
                eventName: string,
                cb: () => void,
              ) => Promise<{ remove: () => void }> | { remove: () => void }
            }
          }
        }
      }
    ).Capacitor

    const sub = cap?.Plugins?.App?.addListener?.('backButton', () => {
      const current = store.getState()
      if (current.authLost) {
        // 401 拦截也要能退：authLost 由凭证失守触发，但 iOS 没有系统返回键，
        // 不给退路就只剩「登录或杀进程」。关掉后回到主界面 / 向导，用户可再登录。
        store.setAuthLost(null)
      } else if (current.authPrompt) {
        // 主动补登的那一页要能被返回键关掉：否则进了「登录管理面板」只能靠按钮出来。
        // 有待续跑的本机接入时，这一步等于取消整段接入（见 store.dismissAuth）。
        store.dismissAuth()
      } else if (current.sheet) {
        // 覆盖层先问内部还有没有「上一级」：商店是「列表 → 详情」两级，提供商插件
        // 里面还能再叠一层「插件源」。不先问就直接 `closeSheet()`，会从详情 / 插件源
        // 一步退出整个商店 —— 源管理里填了一半的表单跟着被销毁（见 store 的返回键
        // 拦截栈）。`runBackHandler()` 返回 true 表示这一层已经自己退完了。
        if (!runBackHandler()) store.closeSheet()
      } else if (current.packaged && isSetupPending()) {
        // 地址表单是门禁里的死角：返回键等价于左上角「返回」，回二选一。
        markSetupPending(false)
        openModePicker()
      } else if (current.profileWizardOpen) {
        // 向导是整屏的：没有档案可回时退回二选一，有档案就回主界面。
        store.closeProfileWizard()
        if (!current.profiles.length) openModePicker()
      } else if (!current.navTabs.includes(current.tab)) {
        store.returnFromSubPage()
      } else if (current.tab !== 'dashboard') {
        store.setTab('dashboard')
      }
    })

    return () => {
      if (sub && typeof (sub as Promise<{ remove: () => void }>).then === 'function') {
        void (sub as Promise<{ remove: () => void }>).then(h => h.remove())
      }
    }
  }, [])

  // 首装二选一：还没配任何服务器、也没做过选择时，先问「本机网关 / 网关服务器」，
  // 而不是直接甩出地址表单。选过之后（agent2api.modePicked = '1'）不再重复拦。
  // pickerOpen 优先：设置页「重新选择连接方式」要在已配置服务器时也能盖住主界面。
  // A2A-PANEL-FIX：浏览器始终管理提供网页的 origin，不能启动或切换原生网关。
  if (packaged && (pickerOpen || (!server && !modePicked))) {
    return (
      <>
        <ModePickerView />
        <ActiveSheetHost />
        <ToastHost />
      </>
    )
  }

  // 在首装页选了「用网关服务器」但还没填地址：交回原来的地址 + Key 表单。
  // 不再要求「一台服务器都没有」：首装页可能刚从本机那条路退回来（地址表里留着
  // 127.0.0.1），此时再选「用网关服务器」也必须能看到表单，而不是掉回主界面。
  if (packaged && setupPending) {
    return (
      <>
        <ServerSetupView />
        <ActiveSheetHost />
        <ToastHost />
      </>
    )
  }

  if (authLost) {
    return (
      <>
        <AuthGateView
          mode={authLost}
          onClose={() => { if (!packaged) { setCookieChecked(false); setCookieSession('checking'); setCookieRetry(n => n + 1) } store.setAuthLost(null) }}
          closeLabel={t('返回')}
        />
        <ConnectionBanner />
        <ActiveSheetHost />
        <ToastHost />
      </>
    )
  }

  // A2A-MOBILE-WEBUI-FIX：手机自带的浏览器直接打开网关（http://127.0.0.1:3065/）时
  // `packaged` 为假、activeServer 就是当前 origin；未登录（没有面板会话/Key）时
  // 首屏直接落到登录门禁（AuthGateView 的 login 模式），而不是一个空壳主界面。
  // 原生 App 形态（packaged=true）不走这里：App 自己的登录/首装流程由上面分支处理。
  // A2A-PANEL-FIX：浏览器 /login 写入的是 HttpOnly Cookie，localStorage 看不到；
  // 首屏必须用 GET /api/session（同源默认携带 cookie）确认会话后才决定是否拦截。
  if (!packaged && !hasStoredCredential()) {
    if (!cookieChecked || cookieSession === 'checking') return (
      <div className='fc-page'>
        <CommonCard>正在确认网关登录状态…</CommonCard>
        <ToastHost />
      </div>
    )
    if (cookieSession === 'unavailable') return (
      <div className='fc-page'>
        <CommonCard>
          <div>暂时无法连接网关，无法确认登录状态。</div>
          <button type='button' className='fc-btn is-primary is-sm is-pill' onClick={() => setCookieRetry(n => n + 1)}>重试</button>
        </CommonCard>
        <ConnectionBanner />
        <ToastHost />
      </div>
    )
    if (cookieSession !== 'authenticated') return (
      <>
        <AuthGateView mode='login' onClose={() => undefined} />
        <ConnectionBanner />
        <ActiveSheetHost />
        <ToastHost />
      </>
    )
  }

  // 用户主动打开的「登录管理面板」。和上面 authLost 的区别在来源与语义：authLost
  // 是凭证失守的整页拦截，这层是用户主动打开、随时可退的覆盖层（两者现在都能关，
  // 但取消这层只关覆盖，不会动凭证状态）。只用 Key 登录的用户本来拿不到面板会话
  // （插件商店写操作 403），设置页给个入口后必须留退路 —— 没有管理员账号的网关，
  // 点进去也不该出不来。
  if (authPrompt) {
    return (
      <>
        <AuthGateView mode='login' onClose={() => store.dismissAuth()} />
        <ConnectionBanner />
        <ActiveSheetHost />
        <ToastHost />
      </>
    )
  }

  // 首装（档案为空）或用户从提示条点回来时，整屏进向导 —— 这时不该有任何
  // 主界面骨架先闪一下，所以放在 authLost 之后、正常布局之前。
  // 「首装页 → 用本机网关」会直接把向导硬打开（profileWizardOpen）；那一瞬
  // profilesStatus 往往还在 loading，只看 ready 会先闪一下主界面再跳回向导。
  if (packaged && server && (profileWizardOpen || (profilesStatus === 'ready' && profiles.length === 0 && !isProfileGateCompleted()))) {
    return (
      <>
        <ProfileOnboardingView />
        <ToastHost />
      </>
    )
  }

  return (
    <>
      {tab === 'dashboard' ? <DashboardView /> : null}
      {tab === 'checkin' ? <CheckinView /> : null}
      {tab === 'scheduled' ? <ScheduledView /> : null}
      {tab === 'accounts' ? <AccountsView /> : null}
      {tab === 'models' ? <ModelsView /> : null}
      {tab === 'routing' ? <RoutingView /> : null}
      {tab === 'keys' ? <KeysView /> : null}
      {/* A2A-CHAT-PAGE-KEEPALIVE-FIX：保留已挂载的 ChatView，切页只隐藏。 */}
      {chatMounted ? (
        <div
          className='mobile-chat-keepalive'
          // A2A-CHAT-PAGE-KEEPALIVE-FIX：包装层必须继承 #root 的完整高度，
          // 否则内部 .fc-app-shell height:100% 失去确定高度，消息区被内容撑开、
          // 输入框贴到上方而不是固定底部。
          style={{ display: tab === 'chat' ? 'block' : 'none', width: '100%', height: '100%', minHeight: 0 }}
          aria-hidden={tab !== 'chat'}
        >
          <ChatView />
        </div>
      ) : null}
      {tab === 'settings' ? <SettingsView /> : null}
      {packaged && <ProfileHintBanner />}
      <ConnectionBanner />
      <MobileClaimVerificationNotice />
      <MobileTaskCaptchaNotice />
      <NavigationDock />
      <ActiveSheetHost />
      <ToastHost />
    </>
  )
}
