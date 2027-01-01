import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  cancelDynamicLogin,
  checkinStoppedNote,
  createAccountDirect,
  fetchCheckinCenter,
  fetchLoginMethods,
  fetchProviderSummary,
  runCheckin,
  submitDynamicCallback,
  setAutoCheckin,
  startDynamicLogin,
  waitDynamicLogin,
  type CheckinCenterPayload,
  type DynamicLoginField,
  type DynamicLoginMethod,
  type DynamicLoginStart,
  type ProviderSummary,
} from '../core/api'
import {
  mergeProviderSummaries,
  resolveSelectedProvider,
  selectableProviders,
} from '../core/add-account-providers'
import { formatRelativeTime, providerDisplayName } from '../core/format'
import { t } from '../core/i18n'
import { apiBase, openExternalUrl, serverIdentity } from '../core/servers'
import { useLoginNoAutoOpen } from '../../../ui-shared/login-browser-prefs'
import { cancelInAppAuth, clearSystemBrowserAuthPending, consumeSystemBrowserAuth, hasLegacyInAppLogin, hasSystemBrowserAuth, isInAppAuthAvailable, openLegacyCookieLogin, openSystemBrowserAuth, readSystemBrowserAuthPending, saveSystemBrowserAuthPending } from '../core/mobile-browser-login'
import {
  callbackSaved,
  classifyDynamicLoginWait,
  fallbackLoginMethodIndex,
  flowAuthUrl,
  isLocalClientOnlyMethod,
  isPluginSideLauncher,
  loginMethodKind,
  pickMobileLoginMethodIndex,
  requiresEmbeddedWindow,
  canRunLoginInSystemBrowser,
  systemBrowserLikelyAutoCompletes,
  systemBrowserCallbackScheme,
  terminalWaitErrorMessage,
} from '../core/mobile-login-model'
import {
  DEFAULT_CREDENTIAL_ACCEPT,
  inspectSoftwareExport,
  isKeyPairPemPrompt,
  multilineLoginPrompt,
  NATIVE_TEXT_LIMIT,
  needsBundlePassword,
  totalAccountCount,
  type CredentialUploadItem,
} from '../../../ui-shared/plugin-credential-analysis'
import { AddCustomProviderForm } from './AddCustomProviderForm'
import { AddAccountSettingsPanel } from './accounts-add-settings'
import { CcSwitchImportPanel } from './accounts-cc-switch'
import { proxyErrorText } from './accounts-proxy-form'
import {
  buildAddAccountSettingsPayload,
  initialAddAccountSettingsDraft,
  type AddAccountSettingsDraft,
} from '../core/accounts-settings'
import { initialProxyDraft, readProxyDraft, type ProxyDraft } from '../core/accounts-proxy'
import { MobileCredentialField, type MobileCredentialSpec } from './MobileCredentialField'
import { MobileInteractionPanel } from './MobileInteractionPanel'
import { MobileSmsLogin } from './MobileSmsLogin'
import { runSmsSuccessActions, smsSuccessActions } from '../core/sms-login-flow'
import { fetchBunRuntime } from '../core/plugins-bun'
import { isEmbeddedScriptEngine } from '../core/plugins-bun-model'
import {
  desktopBrowserAutoSwitchHint,
  formatLoginError,
  isDesktopBrowserLoginError,
  mobileLoginBlockedHint,
  pickDefaultLoginMethodIndex,
} from '../core/login-browser-hint'
import { store, useStore } from '../core/store'
import {
  BottomSheet,
  CommonCard,
  CommonSwitch,
  ConnectedButtonGroup,
  EmptyBlock,
  ListGroup,
  ListItem,
  RecordCard,
  SectionHeader,
  TonalChip,
} from '../ui/components'
import { GlyphIcon, ProviderAvatar } from '../ui/icons'
import { PickerSheet, PickerTrigger, type PickerOption } from '../ui/pickers'

/* ─── 1. 签到中心抽屉 ────────────────────────────────────── */

export function CheckinSheet({ onClose }: { onClose: () => void }) {
  const [data, setData] = useState<CheckinCenterPayload | null>(null)
  const [busyAll, setBusyAll] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)

  const reload = async () => {
    try {
      const res = await fetchCheckinCenter()
      setData(res)
    } catch (err) {
      store.toast(err instanceof Error ? err.message : '加载签到信息失败', 'danger')
    }
  }

  useEffect(() => {
    void reload()
  }, [])

  const todayDone = data?.daily?.todayDone ?? 0
  const todayEligible = data?.daily?.todayEligible ?? 0
  const autoEnabled = Boolean(data?.auto?.enabled)

  const groups = data?.daily?.providers || []
  const flatAccounts =
    groups.flatMap(g =>
      (g.accounts || []).map(a => ({ ...a, provider: a.provider || g.provider, providerLabel: g.label })),
    ) ||
    data?.daily?.accounts ||
    []

  const handleRunAll = async () => {
    if (busyAll) return
    setBusyAll(true)
    try {
      const res = await runCheckin()
      const ok = (res.succeeded ?? 0) + (res.alreadyDone ?? 0)
      store.toast(`一键签到完成：成功 ${ok} 个${checkinStoppedNote(res)}`, 'success')
      await reload()
    } catch (err) {
      store.toast(err instanceof Error ? err.message : '签到失败', 'danger')
    } finally {
      setBusyAll(false)
    }
  }

  const handleRunOne = async (id: string) => {
    if (busyId) return
    setBusyId(id)
    try {
      await runCheckin(id)
      store.toast('已执行账号签到', 'success')
      await reload()
    } catch (err) {
      store.toast(err instanceof Error ? err.message : '签到失败', 'danger')
    } finally {
      setBusyId(null)
    }
  }

  return (
    <BottomSheet
      open
      title='每日签到中心'
      onClose={onClose}
      actions={
        <button
          type='button'
          className='fc-btn is-primary is-sm is-pill'
          disabled={busyAll || todayEligible === 0}
          onClick={handleRunAll}
        >
          {busyAll ? '签到中…' : '全部签到'}
        </button>
      }
    >
      <ListGroup>
        <ListItem
          icon='calendar'
          title={`今日进度 ${todayDone} / ${todayEligible}`}
          subtitle='每日定时或手动领取上游免费积分'
          trailing={
            <TonalChip tone={todayDone >= todayEligible && todayEligible > 0 ? 'success' : 'primary'}>
              {todayEligible === 0 ? '无支持账号' : todayDone >= todayEligible ? '已完成' : '待签到'}
            </TonalChip>
          }
        />
        <ListItem
          icon='bolt'
          title='自动每日签到'
          subtitle='网关在后台按计划自动执行签到'
          trailing={
            <CommonSwitch
              checked={autoEnabled}
              onChange={async next => {
                setData(prev => (prev ? { ...prev, auto: { enabled: next } } : prev))
                try {
                  await setAutoCheckin(next)
                  store.toast(next ? '已开启自动签到' : '已关闭自动签到', 'success')
                } catch (err) {
                  store.toast(err instanceof Error ? err.message : '设置失败', 'danger')
                  await reload()
                }
              }}
            />
          }
        />
      </ListGroup>

      {flatAccounts.length === 0 ? (
        <EmptyBlock
          icon='calendar'
          title='暂无支持签到的账号'
          description='添加支持每日签到的提供商账号（如 WorkBuddy、智谱、Qoder 等）后会在此显示'
        />
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <SectionHeader title='账号签到状态' />
          {flatAccounts.map(acc => (
            <RecordCard key={acc.id}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                  <ProviderAvatar provider={acc.provider} label={acc.providerLabel} size={36} />
                  <div style={{ minWidth: 0 }}>
                    <div
                      style={{
                        fontSize: 14,
                        fontWeight: 700,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {acc.name || acc.id}
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>
                      {providerDisplayName(acc.provider, acc.providerLabel)}
                      {acc.lastAt ? ` · ${formatRelativeTime(acc.lastAt)}` : ''}
                    </div>
                  </div>
                </div>

                {acc.todayDone ? (
                  <TonalChip tone='success'>今日已签</TonalChip>
                ) : (
                  <button
                    type='button'
                    className='fc-btn is-tonal is-sm is-pill'
                    disabled={busyId === acc.id}
                    onClick={() => void handleRunOne(acc.id)}
                  >
                    {busyId === acc.id ? '执行中…' : '签到'}
                  </button>
                )}
              </div>
              {acc.lastMessage ? (
                <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>
                  {acc.lastMessage}
                </div>
              ) : null}
            </RecordCard>
          ))}
        </div>
      )}
    </BottomSheet>
  )
}

/* ─── 2. 添加账号抽屉（支持动态 OAuth 与凭证录入） ──────── */

export function AddAccountSheet({
  defaultProvider,
  initialTab = 'plugin',
  onClose,
}: {
  defaultProvider?: string
  initialTab?: 'plugin' | 'preset' | 'custom'
  onClose: () => void
}) {
  const { session } = useStore()
  /**
   * 可选提供商 = 首屏那份摘要 ∪ 打开抽屉时现拉的一份（判据见
   * `core/add-account-providers.ts`）。
   *
   * ── 为什么要两源合并 ──────────────────────────────────────
   * `session.accounts.providers` 是 App 首屏读的：它可能早于插件加载完成，
   * 那时刚装的家还没登记、或者 `loginAvailable` 还是 false。只认它的话，
   * 用户装好插件、插件商店里显示「已启用」，这个下拉里却只有内置那几家
   * （手机端实测故障）。现拉那一份才知道「插件已经 ready」。
   */
  const [liveProviders, setLiveProviders] = useState<ProviderSummary[] | null>(null)
  /**
   * iOS 内嵌脚本引擎（`engine === 'qjs'`）：脚本插件里「自己 spawn 电脑浏览器」的登录
   * 方式在这类环境下必然失败（未找到 Chrome 或 Edge）。探测一次运行时（quiet GET），
   * 失败按非内嵌处理，不影响其它登录方式。
   */
  const [embeddedEngine, setEmbeddedEngine] = useState(false)
  const embeddedRef = useRef(false)
  embeddedRef.current = embeddedEngine
  /** 打包后的手机 App 是否具备通用登录 WebView（iOS WKWebView / Android WebView）。 */
  const inAppAvailable = useMemo(() => isInAppAuthAvailable(), [])
  const providerSummaries = useMemo(
    () => mergeProviderSummaries(session?.accounts?.providers, liveProviders),
    [session?.accounts?.providers, liveProviders],
  )
  const providers = useMemo(
    () => selectableProviders(providerSummaries),
    [providerSummaries],
  )
  const [addTab, setAddTab] = useState<'plugin' | 'preset' | 'custom' | 'import'>(initialTab)
  useEffect(() => {
    if (addTab !== 'plugin') return
    let cancelled = false
    void fetchBunRuntime()
      .then(runtime => {
        if (!cancelled) setEmbeddedEngine(isEmbeddedScriptEngine(runtime))
      })
      .catch(() => {
        /* 旧网关没有运行时接口：保持非内嵌行为 */
      })
    return () => {
      cancelled = true
    }
  }, [addTab])

  const [selectedProvider, setSelectedProvider] = useState(
    () => defaultProvider || providers[0]?.id || 'codebuddy',
  )
  const [methods, setMethods] = useState<DynamicLoginMethod[]>([])
  const [methodIdx, setMethodIdx] = useState(0)
  const [loadingMethods, setLoadingMethods] = useState(false)
  const [inputs, setInputs] = useState<Record<string, string>>({})
  const [uploads, setUploads] = useState<CredentialUploadItem[]>([])
  const [bundlePassword, setBundlePassword] = useState('')
  const [accountName, setAccountName] = useState('')
  const [loginFlow, setLoginFlow] = useState<DynamicLoginStart | null>(null)
  // A2A-AUTH-FIX：登录任务绑定发起时的网关，切服务器后不得把旧 state 送到新网关。
  const [loginBase, setLoginBase] = useState('')
  const loginBaseRef = useRef('')
  loginBaseRef.current = loginBase
  const [smsFlow, setSmsFlow] = useState('')
  const [busy, setBusy] = useState(false)
  const [statusMsg, setStatusMsg] = useState('')
  const [providerPickerOpen, setProviderPickerOpen] = useState(false)
  const [selectFieldOpen, setSelectFieldOpen] = useState('')
  const [addSettings, setAddSettings] = useState<AddAccountSettingsDraft>(() => initialAddAccountSettingsDraft())
  const [proxyDraft, setProxyDraft] = useState<ProxyDraft>(() => initialProxyDraft())
  const [balanceQueryValues, setBalanceQueryValues] = useState<Record<string, string>>({})
  const [noAutoOpen, setNoAutoOpen] = useLoginNoAutoOpen()
  // A2A-AUTH-BROWSER-FIX: 非内嵌 OAuth 可由系统浏览器完成；插件声明内嵌或 Cookie 捕获时仍用 App 内窗口。
  const [systemBrowserPreference, setSystemBrowser] = useState(false)
  const activeFlowRef = useRef('')
  const activeFlowBaseRef = useRef('')
  // A2A-MOBILE-RACE-FIX: 异步启动/回调只允许当前生命周期和当前尝试修改状态。
  const oauthAttemptRef = useRef(0)
  const aliveRef = useRef(true)
  /**
   * 短信登录成功后要做的收尾（toast + 刷新账号列表 + 关抽屉）。
   *
   * 用 ref 存最新回调：`MobileSmsLogin` 的 `onSuccess` 只在挂载时捕获一次，
   * 而 `onClose` 每次父级渲染都可能是新函数；走 ref 才能保证回调永远是
   * 本轮最新的那个（避免旧闭包里的 `onClose` 无效 / 抽屉关不掉）。
   */
  const smsSuccessRef = useRef<() => void>(() => {})

  const oauthFlowToken = loginFlow?.state || loginFlow?.flow || ''
  useEffect(() => {
    if (smsFlow) activeFlowRef.current = smsFlow
    else if (!oauthFlowToken) activeFlowRef.current = ''
  }, [smsFlow, oauthFlowToken])

  const cancelActiveFlow = useCallback(() => {
    oauthAttemptRef.current += 1
    const token = activeFlowRef.current
    // A2A-AUTH-FLOW-CANCEL-FIX：取消回调必须稳定，不能依赖 loginBase。
    // 发起登录后 setLoginBase 会重渲染；若 cancelActiveFlow 的依赖变化，加载登录方式的
    // effect 会重跑并立即取消刚创建的任务（网页登录闪一下无反应）或清空短信流程。
    const flowBase = activeFlowBaseRef.current || loginBaseRef.current || apiBase()
    activeFlowBaseRef.current = ''
    // A2A-MOBILE-LOGIN-WAIT-FIX: 取消登录时即使 flow token 尚未写入状态，也关闭 App 内原生登录窗口。
    void cancelInAppAuth()
    if (!token) return
    activeFlowRef.current = ''
    setLoginFlow(null)
    setLoginBase('')
    setSmsFlow('')
    setBusy(false)
    void cancelDynamicLogin(token, flowBase)
  }, [])

  const handleClose = useCallback(() => {
    clearSystemBrowserAuthPending()
    cancelActiveFlow()
    onClose()
  }, [cancelActiveFlow, onClose])

  /**
   * 短信 / 验证码登录成功后的统一收尾（与桌面端 `afterAdd` 对齐）：
   *   toast「账号添加成功」→ 强制刷新账号列表 → 关闭添加抽屉。
   *
   * 顺序有讲究：先 toast 再关抽屉，`ToastHost` 在 App 根部（抽屉之上），
   * 关闭不会吃掉提示；刷新走 `store.refresh(true)` 以避免被在途请求吞掉。
   * 用 ref 包裹并让 `activeFlowRef` 立即清空，防止 `handleClose` 在组件卸载
   * 时再对已完成的 flow 发一次 cancel（会把刚保存成功的账号回滚成已取消）。
   */
  const finishSmsSuccess = useCallback(() => {
    activeFlowRef.current = ''
    activeFlowBaseRef.current = ''
    setLoginFlow(null)
    setLoginBase('')
    setSmsFlow('')
    // 顺序与桌面端 afterAdd 一致：toast → refresh(true) → 关闭抽屉。
    // 动作清单在 core/sms-login-flow.ts 里（有单测覆盖），这里只做执行适配。
    // close 直接走 onClose：flow 已经清空，再走 handleClose 只会多一次空 cancel。
    runSmsSuccessActions(smsSuccessActions(t), {
      toast: (text, tone) => store.toast(text, tone),
      refresh: force => void store.refresh(force),
      close: onClose,
    })
  }, [onClose])

  smsSuccessRef.current = finishSmsSuccess

  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
      oauthAttemptRef.current += 1
      const token = activeFlowRef.current
      activeFlowRef.current = ''
      if (token) void cancelDynamicLogin(token, activeFlowBaseRef.current || apiBase())
      activeFlowBaseRef.current = ''
      void cancelInAppAuth()
    }
  }, [])

  /**
   * 打开抽屉就现拉一份提供商摘要。
   *
   * 失败静默退回首屏那一份（`liveProviders` 保持 null，合并时被忽略）：
   * 一次读不到不该把已经能选的列表清空。抽屉是低频操作，一次轻量 GET 值得。
   */
  useEffect(() => {
    const controller = new AbortController()
    fetchProviderSummary(controller.signal)
      .then(list => setLiveProviders(list))
      .catch(() => {
        /* 读不到就退回 session 那一份 */
      })
    return () => controller.abort()
  }, [])

  /**
   * 选中值跟随列表落地：列表是异步到的，`defaultProvider` 或首屏第一项都可能
   * 不在最终列表里（插件刚装好、首屏那份过旧）。这时原样保留会让下面的
   * `fetchLoginMethods` 打一个不存在的家，登录方式空着 —— 看起来就是
   * 「这家提供商什么都没有」。回落规则见 `resolveSelectedProvider`。
   */
  useEffect(() => {
    const next = resolveSelectedProvider(providers, selectedProvider)
    if (next && next !== selectedProvider) setSelectedProvider(next)
  }, [providers, selectedProvider])

  useEffect(() => {
    if (!inAppAvailable) return
    void consumeSystemBrowserAuth().then(callbackUrl => {
      const pending = readSystemBrowserAuthPending()
      if (!callbackUrl || !pending) return
      void submitDynamicCallback(pending.state, callbackUrl, pending.base)
        .then(result => {
          clearSystemBrowserAuthPending()
          if (callbackSaved(result) || result.accepted) {
            store.toast(t('系统浏览器授权已收到，正在完成账号验证…'), 'success')
            void store.refresh(true)
            onClose()
          } else if (result.hint) store.toast(t(result.hint), 'danger')
        })
        .catch(() => { clearSystemBrowserAuthPending() })
    })
  }, [])

  useEffect(() => {
    if (!selectedProvider) return
    cancelActiveFlow()
    const controller = new AbortController()
    setLoadingMethods(true)
    setStatusMsg('')
    fetchLoginMethods(selectedProvider, controller.signal)
      .then(res => {
        const list = res.methods || []
        setMethods(list)
        setMethodIdx(
          inAppAvailable || embeddedRef.current
            ? pickMobileLoginMethodIndex(list, inAppAvailable)
            : pickDefaultLoginMethodIndex(list, embeddedRef.current),
        )
        setInputs({})
        setUploads([])
        setBundlePassword('')
      })
      .catch(() => {
        setMethods([])
      })
      .finally(() => setLoadingMethods(false))
    return () => controller.abort()
  }, [selectedProvider, cancelActiveFlow])

  // A2A-MOBILE-RETURN-FIX: 直接保存和异步等待共用一次性出口，父组件刷新不重置等待。
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  const finishOAuth = useCallback((token: string) => {
    if (!token || !aliveRef.current || activeFlowRef.current !== token) return
    oauthAttemptRef.current += 1
    activeFlowRef.current = ''
    setLoginFlow(null)
    closeRef.current()
    store.toast(t('账号授权成功'), 'success')
    void store.refresh(true)
  }, [])

  useEffect(() => {
    if (!oauthFlowToken) return
    const flowBase = loginBase || apiBase()
    const controller = new AbortController()
    let polling = false
    const poll = async () => {
      if (polling || controller.signal.aborted || activeFlowRef.current !== oauthFlowToken) return
      polling = true
      try {
        const res = await waitDynamicLogin(oauthFlowToken, controller.signal, flowBase)
        if (controller.signal.aborted || activeFlowRef.current !== oauthFlowToken) return
        const outcome = classifyDynamicLoginWait(res)
        if (outcome.kind === 'saved') {
          finishOAuth(oauthFlowToken)
        } else if (outcome.kind === 'error') {
          clearInterval(timer)
          controller.abort()
          if (activeFlowRef.current !== oauthFlowToken) return
          activeFlowRef.current = ''
          setLoginFlow(null)
          setStatusMsg(isDesktopBrowserLoginError(outcome.message)
            ? t('此方式需要电脑浏览器，请选择插件提供的其他登录方式。')
            : formatLoginError(outcome.message, t))
        }
      } catch (err) {
        // 短暂断网后下一轮重试；任务过期(404)等不可重试错误要停下来提示。
        const terminal = terminalWaitErrorMessage(err)
        if (terminal) {
          clearInterval(timer)
          controller.abort()
          if (activeFlowRef.current !== oauthFlowToken) return
          activeFlowRef.current = ''
          setLoginFlow(null)
          setStatusMsg(formatLoginError(terminal, t))
        }
      } finally {
        polling = false
      }
    }
    const timer = setInterval(poll, Math.max(500, loginFlow?.pollIntervalMs || 2000))
    document.addEventListener('visibilitychange', poll)
    return () => {
      document.removeEventListener('visibilitychange', poll)
      clearInterval(timer)
      controller.abort()
    }
  }, [oauthFlowToken, loginFlow?.pollIntervalMs, finishOAuth, loginBase])

  useEffect(() => {
    setAddSettings(initialAddAccountSettingsDraft())
    setProxyDraft(initialProxyDraft())
    setBalanceQueryValues({})
  }, [selectedProvider])

  const currentMethod = methods[methodIdx]
  const selectedProviderSummary = providerSummaries.find(item => item.id === selectedProvider)
  const addUaEditable = selectedProviderSummary?.userAgentOverridable === true
  const addSupportsUsage = session?.accountFeatures?.[selectedProvider]?.usage !== false
  const methodIndex = currentMethod?.methodIndex ?? currentMethod?.index ?? methodIdx
  const methodKind = currentMethod?.type || currentMethod?.kind || ''
  // A2A-AUTH-BROWSER-FIX：切换方式时不可让旧的浏览器偏好绕过内嵌或 Cookie 限制。
  const systemBrowser = systemBrowserPreference && canRunLoginInSystemBrowser(currentMethod)
  const rawPrompts: DynamicLoginField[] = currentMethod?.prompts || currentMethod?.fields || currentMethod?.inputs || []
  const visiblePrompts = rawPrompts.filter(field => {
    if (!field.when) return true
    const currentVal = inputs[field.when.key] ?? ''
    const eq = currentVal === field.when.value
    return field.when.op === 'neq' ? !eq : eq
  })
  const isSmsMethod = methodKind === 'sms' && Boolean(currentMethod?.sms)
  // 只有插件声明的「本机客户端导入」才是 desktop；desktopOnly 的 OAuth 只是要求内嵌窗口，
  // 手机 App 的通用登录 WebView 可以承载，不能再一律当成「手机端暂不支持」。
  const isDesktopMethod = methodKind === 'desktop'
  const isOAuthMethod = !isSmsMethod && !isDesktopMethod && methodKind !== 'api'
  /**
   * 手机端无法直接发起的原因：
   *   - local-client：读取网关本机桌面客户端/网页凭据，手机没有对应客户端；
   *   - plugin-side：网关上运行的插件自己启动浏览器（opened:true），没有可交给手机打开的授权地址；
   *   - embedded-only：需要内嵌窗口，但当前客户端没有 App 内登录 WebView（Web/PWA）。
   */
  const mobileBlockedReason: '' | 'local-client' | 'plugin-side' | 'embedded-only' =
    methodKind === 'oauth' && isLocalClientOnlyMethod(currentMethod)
      ? 'local-client'
      : (inAppAvailable || embeddedEngine) && isPluginSideLauncher(currentMethod)
        ? 'plugin-side'
        : methodKind === 'oauth' && requiresEmbeddedWindow(currentMethod) && !inAppAvailable
          ? 'embedded-only'
          : ''
  const desktopBrowserBlocked = Boolean(mobileBlockedReason)
  const methodUnavailableReason = currentMethod?.unavailableReason
    || (isDesktopMethod && !desktopBrowserBlocked
      ? t('此登录方式需在电脑桌面端本机读取，手机端暂不支持')
      : '')
  useEffect(() => {
    if (!embeddedEngine || methods.length === 0) return
    setMethodIdx(previous => {
      const method = methods[previous]
      if (!(method && (isPluginSideLauncher(method) || requiresEmbeddedWindow(method)))) return previous
      const next = pickMobileLoginMethodIndex(methods, inAppAvailable)
      if (next !== previous) {
        const fallbackName = methods[next]?.label || methods[next]?.title || t('方式 {n}', { n: next + 1 })
        store.toast(desktopBrowserAutoSwitchHint(t, fallbackName), 'info')
      }
      return next
    })
  }, [embeddedEngine, methods, inAppAvailable])

  const primaryCredential: MobileCredentialSpec | undefined = (() => {
    if (currentMethod?.file) {
      return { ...currentMethod.file, declared: true }
    }
    if (methodKind !== 'api' || currentMethod?.dynamicPrompts) return undefined
    const candidate = rawPrompts.find(field => {
      if (field.when) return false
      const key = field.key || field.name || ''
      if (!key) return false
      const promptType = field.type === 'select' ? 'select' : 'text'
      const probe = { key, type: promptType as 'text' | 'select', label: field.label || key, placeholder: field.placeholder }
      return multilineLoginPrompt(probe) && !isKeyPairPemPrompt(probe)
    })
    if (!candidate) return undefined
    const key = candidate.key || candidate.name || ''
    return {
      field: key,
      accept: DEFAULT_CREDENTIAL_ACCEPT,
      maxBytes: NATIVE_TEXT_LIMIT,
      binary: false,
      declared: false,
    }
  })()
  const primaryText = primaryCredential ? (inputs[primaryCredential.field] || '') : ''
  const pastedExport = !uploads.length && primaryCredential ? inspectSoftwareExport(primaryText) : undefined
  const requiresBundlePassword = Boolean(primaryCredential && needsBundlePassword(uploads, primaryText))
  const isMultiImport = uploads.length > 1 || uploads.some(item => item.exportKind === 'multi') || pastedExport?.kind === 'multi'
  const plannedAccountCount = primaryCredential ? totalAccountCount(uploads, primaryText) : 0

  const handleStartOAuth = async () => {
    if (desktopBrowserBlocked) {
      store.toast(mobileLoginBlockedHint(t, mobileBlockedReason || 'plugin-side'), 'danger')
      return
    }
    if (busy || methodUnavailableReason) return
    const request = ++oauthAttemptRef.current
    const requestBase = apiBase()
    setBusy(true)
    setStatusMsg('')
    try {
      // 手机 App 自带 WebView：要求内嵌窗口的 desktopOnly / embeddedOnly 与普通 OAuth
      // 都用 mode=embedded 发起；授权地址由宿主返回，回调由 App 内 WebView 拦截后回传。
      const inAppMode = inAppAvailable && isOAuthMethod
      // A2A-AUTH-BROWSER-FIX：浏览器模式不能触发需要内嵌窗口的桌面登录；Cookie 型插件继续使用 App 内隔离窗口。
      // A2A-MOBILE-AUTH-PLUGIN-FIX：显式 mode=mobile 才进入手机 WebView mobileAuth 路径；
      // 桌面内嵌模式 embedded 仍走插件原 authorize，不被手机分支截走。
      const mobileWebMode = inAppMode && Boolean(currentMethod?.mobileAuth)
      const payloadInputs: Record<string, string> = {}
      for (const field of visiblePrompts) {
        const key = field.key || field.name || ''
        if (!key) continue
        const fallback = field.default ?? field.defaultValue
        if (inputs[key] !== undefined) payloadInputs[key] = inputs[key]
        else if (fallback !== undefined) payloadInputs[key] = fallback
      }
      const flow = await startDynamicLogin({
        provider: selectedProvider,
        methodIndex,
        inputs: payloadInputs,
        mode: mobileWebMode ? 'mobile' : (inAppMode && !systemBrowser ? 'embedded' : 'external'),
        ...(inAppAvailable && systemBrowser && hasSystemBrowserAuth() ? { mobileCallbackUrl: 'agent2api-auth://oauth/callback' } : {}),
      })
      const token = flow.state || flow.flow || ''
      if (!aliveRef.current || oauthAttemptRef.current !== request) {
        if (token) void cancelDynamicLogin(token, requestBase)
        return
      }
      activeFlowRef.current = token
      activeFlowBaseRef.current = requestBase
      setLoginBase(requestBase)
      setLoginFlow(flow)
      const authUrl = flowAuthUrl(flow)
      if (authUrl && (!inAppMode || systemBrowser) && !noAutoOpen) {
        // A2A-AUTH-BROWSER-FIX：原生 App 优先使用系统认证会话，授权回调 URL 直接回到 App 并提交给发起任务的原网关；不支持时才回退普通外部浏览器。
        // 系统授权桥仅处理网关代理回环回调的授权链接；普通外部授权继续走浏览器/轮询。
        const callbackScheme = inAppAvailable && systemBrowser ? systemBrowserCallbackScheme(flow.mobileCallbackUrl || authUrl) : ''
        if (inAppAvailable && systemBrowser && callbackScheme && hasSystemBrowserAuth()) {
          saveSystemBrowserAuthPending({ base: requestBase, state: token, provider: selectedProvider, methodIndex })
          void openSystemBrowserAuth({ url: authUrl, callbackScheme })
            .then(result => {
              if (!aliveRef.current || oauthAttemptRef.current !== request || !result.callbackUrl) return
              return submitDynamicCallback(token, result.callbackUrl, requestBase).then(submitted => {
                if (!aliveRef.current || oauthAttemptRef.current !== request) return
                if (submitted.retryable) { setStatusMsg(submitted.hint || t('回调未被接受，请重新授权')); return }
                if (callbackSaved(submitted)) {
                  clearSystemBrowserAuthPending()
                  oauthAttemptRef.current += 1
                  activeFlowRef.current = ''
                  activeFlowBaseRef.current = ''
                  setLoginFlow(null)
                  setLoginBase('')
                  onClose()
                  store.toast(t('账号授权成功'), 'success')
                  void store.refresh(true)
                } else if (submitted.accepted) {
                  store.toast(t('授权已提交，正在完成账号验证…'), 'success')
                }
              })
            })
            .catch(error => {
              if (!aliveRef.current || oauthAttemptRef.current !== request) return
              const text = error instanceof Error ? error.message : ''
              if (text && text !== '系统浏览器授权已取消') setStatusMsg(formatLoginError(text, t))
            })
          return
        }
        void openExternalUrl(authUrl)
        if (inAppAvailable && systemBrowser) store.toast(systemBrowserLikelyAutoCompletes(flow, currentMethod)
          ? t('已用系统浏览器打开授权页；插件将自动完成授权，返回 App 后同步账号。')
          : t('已用系统浏览器打开授权页；完成后返回 App，必要时粘贴授权回调。'), 'info')
      }
    } catch (err) {
      if (!aliveRef.current || oauthAttemptRef.current !== request) return
      const raw = err instanceof Error ? err.message : t('启动登录失败')
      store.toast(formatLoginError(raw, t), 'danger')
      // 手机端检测：登录方式依赖电脑上的 Chrome/Edge（插件自启本机浏览器 + CDP）→
      // 自动切到下一个可在手机上完成的登录方式（粘贴令牌 / 网页令牌 / API Key）。
      if ((inAppAvailable || embeddedEngine) && isDesktopBrowserLoginError(raw)) {
        const fallbackIdx = fallbackLoginMethodIndex(methods, methodIdx, inAppAvailable)
        if (fallbackIdx >= 0) {
          cancelActiveFlow()
          setMethodIdx(fallbackIdx)
          setUploads([])
          setBundlePassword('')
          setStatusMsg('')
          const fallbackName = methods[fallbackIdx]?.label || methods[fallbackIdx]?.title || t('方式 {n}', { n: fallbackIdx + 1 })
          store.toast(t('该方式依赖电脑上的浏览器，已自动切换到「{name}」', { name: fallbackName }), 'info')
        }
      }
    } finally {
      if (oauthAttemptRef.current === request) setBusy(false)
    }
  }

  /**
   * 兜底：网关侧插件自启浏览器（opened:true、没有可打开的授权地址）时，使用已知的
   * 官方登录页映射在 App 内 WebView 完成登录，得到 Cookie 后提交给该插件的「粘贴 Cookie」方式。
   * 只服务有映射的插件（当前为 antmaas）；其余 Cookie 型插件走宿主统一的 login.start 流程。
   */
  const handleInAppBrowserLogin = async () => {
    if (busy || !selectedProvider) return
    const request = ++oauthAttemptRef.current
    const requestBase = apiBase()
    setBusy(true)
    setStatusMsg('')
    try {
      const { cookie } = await openLegacyCookieLogin(selectedProvider)
      if (!aliveRef.current || oauthAttemptRef.current !== request) return
      const cookieMethod = methods.find((m, i) =>
        i !== methodIdx &&
        !isPluginSideLauncher(m) &&
        !isLocalClientOnlyMethod(m) &&
        (m.prompts || m.fields || m.inputs || []).some((f: DynamicLoginField) => {
          const key = String(f.key || f.name || '').toLowerCase()
          return key === 'cookie' || key.includes('cookie')
        }),
      )
      if (!cookieMethod) {
        store.toast(t('已拿到登录 Cookie，但该提供商没有「粘贴 Cookie」登录方式，无法自动提交'), 'danger')
        return
      }
      const mi = cookieMethod.methodIndex ?? cookieMethod.index ?? methods.indexOf(cookieMethod)
      const field = (cookieMethod.prompts || cookieMethod.fields || cookieMethod.inputs || []).find((f: DynamicLoginField) => {
        const key = String(f.key || f.name || '').toLowerCase()
        return key === 'cookie' || key.includes('cookie')
      })
      const fieldKey = String(field?.key || field?.name || 'cookie')
      const flow = await startDynamicLogin({ provider: selectedProvider, methodIndex: mi, inputs: { [fieldKey]: cookie } })
      const token = flow.state || flow.flow || ''
      if (!aliveRef.current || oauthAttemptRef.current !== request) {
        if (token) void cancelDynamicLogin(token, requestBase)
        return
      }
      activeFlowRef.current = token
      activeFlowBaseRef.current = requestBase
      setLoginBase(requestBase)
      setLoginFlow(flow)
      setStatusMsg(t('已拿到登录 Cookie，正在完成账号登录…'))
    } catch (err) {
      if (!aliveRef.current || oauthAttemptRef.current !== request) return
      const raw = err instanceof Error ? err.message : t('内嵌浏览器登录失败')
      store.toast(raw, 'danger')
    } finally {
      if (oauthAttemptRef.current === request) setBusy(false)
    }
  }

  const handleDirectSubmit = async () => {
    if (desktopBrowserBlocked) {
      store.toast(mobileLoginBlockedHint(t, mobileBlockedReason || 'plugin-side'), 'danger')
      return
    }
    if (busy || methodUnavailableReason) return
    const parsedProxy = readProxyDraft(proxyDraft)
    if (!parsedProxy.ok) {
      store.toast(proxyErrorText(parsedProxy.error), 'danger')
      return
    }
    const builtSettings = buildAddAccountSettingsPayload(addSettings, {
      uaEditable: addUaEditable,
      supportsUsage: addSupportsUsage,
      proxy: parsedProxy.value,
    })
    if (builtSettings.error) {
      store.toast(t(builtSettings.error, { max: 300, min: 30 }), 'danger')
      return
    }
    setBusy(true)
    try {
      const payloadInputs: Record<string, string> = {}
      for (const field of visiblePrompts) {
        const key = field.key || field.name || ''
        if (!key) continue
        const fallback = field.default ?? field.defaultValue
        if (inputs[key] !== undefined) payloadInputs[key] = inputs[key]
        else if (fallback !== undefined) payloadInputs[key] = fallback
      }

      const buildFileFields = (
        item: CredentialUploadItem | undefined,
        fieldsMap: Record<string, string>,
      ): { authFileContent?: string; authFileB64?: string; authFileName?: string } => {
        if (!primaryCredential) return {}
        if (item?.base64 && primaryCredential.binary) {
          return { authFileB64: item.base64, authFileName: item.name }
        }
        if (item?.exportKind && item.text !== undefined) {
          return item.name ? { authFileContent: item.text, authFileName: item.name } : { authFileContent: item.text }
        }
        const hasExtra = Object.entries(fieldsMap).some(
          ([k, v]) => k !== primaryCredential.field && k !== 'name' && v.trim(),
        )
        if (hasExtra) return {}
        if (item?.text !== undefined) {
          if (!primaryCredential.declared) return {}
          return item.name ? { authFileContent: item.text, authFileName: item.name } : { authFileContent: item.text }
        }
        const pasted = fieldsMap[primaryCredential.field]
        if (pasted && inspectSoftwareExport(pasted)) {
          return { authFileContent: pasted }
        }
        return {}
      }

      const trimmedPassword = bundlePassword.trim()
      if (requiresBundlePassword && !trimmedPassword) {
        store.toast(t('请输入 zcode-switch 导出包口令'), 'danger')
        return
      }

      const batchItems: CredentialUploadItem[] = uploads.length > 0
        ? uploads
        : (pastedExport?.kind === 'multi' && primaryCredential
            ? [{
                id: 'paste',
                name: '',
                size: primaryText.length,
                text: primaryText,
                exportKind: 'multi',
                accountCount: pastedExport.accountCount,
                ...(pastedExport.sealedKind ? { sealedKind: pastedExport.sealedKind } : {}),
              }]
            : [])

      if (batchItems.length > 1 || batchItems.some(item => item.exportKind === 'multi')) {
        let okCount = 0
        let failCount = 0
        const failedIds = new Set<string>()
        let firstError = ''
        for (const item of batchItems) {
          const itemInputs: Record<string, string> = { ...payloadInputs }
          if (primaryCredential && item.text !== undefined) {
            itemInputs[primaryCredential.field] = item.text
          }
          try {
            const res = await createAccountDirect({
              provider: selectedProvider,
              methodIndex,
              inputs: itemInputs,
              ...(trimmedPassword ? { bundlePassword: trimmedPassword } : {}),
              ...buildFileFields(item, itemInputs),
              ...builtSettings.payload,
            })
            if (res?.batch) {
              const imported = (res.added ?? 0) + (res.updated ?? 0)
              okCount += imported
              failCount += res.failed ?? 0
              if (imported === 0 && (res.failed ?? 0) > 0) failedIds.add(item.id)
            } else {
              okCount += 1
            }
          } catch (err) {
            failCount += 1
            failedIds.add(item.id)
            if (!firstError) firstError = err instanceof Error ? err.message : t('添加账号失败')
          }
        }
        void store.refresh(true)
        if (okCount > 0 && failCount === 0) {
          store.toast(t('账号添加成功'), 'success')
          onClose()
          return
        }
        if (okCount > 0) {
          const remaining = uploads.filter(item => failedIds.has(item.id))
          setUploads(remaining)
          store.toast(
            t('已导入 {ok} 个账号，{fail} 项失败', { ok: okCount, fail: failCount }),
            'danger',
          )
          return
        }
        store.toast(firstError || t('添加账号失败'), 'danger')
        return
      }

      const singleItem = uploads[0]
      if (singleItem && primaryCredential && singleItem.text !== undefined) {
        payloadInputs[primaryCredential.field] = singleItem.text
      }
      await createAccountDirect({
        provider: selectedProvider,
        methodIndex,
        name: accountName.trim() || undefined,
        inputs: payloadInputs,
        ...(trimmedPassword ? { bundlePassword: trimmedPassword } : {}),
        ...buildFileFields(singleItem, payloadInputs),
        ...builtSettings.payload,
      })
      store.toast(t('账号添加成功'), 'success')
      void store.refresh(true)
      onClose()
    } catch (err) {
      store.toast(err instanceof Error ? err.message : t('添加账号失败'), 'danger')
    } finally {
      setBusy(false)
    }
  }

  return (
    <BottomSheet
      open
      title={t('添加账号')}
      onClose={handleClose}
      fixedHeader={
        <ConnectedButtonGroup
          options={[
            { id: 'plugin', label: t('插件登录') },
            { id: 'preset', label: t('API 模板') },
            { id: 'custom', label: t('自建 API') },
            { id: 'import', label: t('导入') },
          ]}
          value={addTab}
          onChange={next => {
            if (next === addTab) return
            cancelActiveFlow()
            setAddTab(next)
          }}
        />
      }
    >
      {addTab === 'import' ? (
        <CcSwitchImportPanel onDone={handleClose} />
      ) : addTab !== 'plugin' ? (
        <AddCustomProviderForm mode={addTab} onSuccess={handleClose} />
      ) : (
        <>
          <CommonCard>
        <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--fc-text-secondary)' }}>
          {t('选择提供商')}
        </div>
        {(() => {
          const providerList: PickerOption[] =
            providers.length > 0
              ? providers.map(p => ({
                  value: p.id,
                  label: providerDisplayName(p.id, p.label),
                  subtitle: p.id,
                }))
              : [
                  { value: 'codebuddy', label: 'CodeBuddy' },
                  { value: 'qoder', label: 'Qoder' },
                  { value: 'zcode', label: 'ZCode' },
                  { value: 'zhipu', label: '智谱清言' },
                  { value: 'deepseek', label: 'DeepSeek' },
                  { value: 'kimi', label: 'Kimi' },
                ]
          const currentLabel =
            providerList.find(o => o.value === selectedProvider)?.label
            || providerDisplayName(selectedProvider)
          return (
            <>
              <PickerTrigger
                valueLabel={currentLabel}
                disabled={busy}
                onClick={() => setProviderPickerOpen(true)}
                ariaLabel={t('选择提供商')}
              />
              <PickerSheet
                open={providerPickerOpen}
                title={t('选择提供商')}
                searchable
                searchPlaceholder={t('搜索提供商名称或标识')}
                options={providerList}
                value={selectedProvider}
                onSelect={setSelectedProvider}
                onClose={() => setProviderPickerOpen(false)}
              />
            </>
          )
        })()}

        {methods.length > 1 ? (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 4 }}>
            {methods.map((m, idx) => (
              <button
                key={idx}
                type='button'
                className={`fc-btn is-sm is-pill ${idx === methodIdx ? 'is-primary' : ''}`}
                onClick={() => {
                  if (idx === methodIdx) return
                  cancelActiveFlow()
                  setMethodIdx(idx)
                  setUploads([])
                  setBundlePassword('')
                  setStatusMsg('')
                }}
              >
                {m.label || m.title || t('方式 {n}', { n: idx + 1 })}
                {(inAppAvailable || embeddedEngine) && (isPluginSideLauncher(m) || (loginMethodKind(m) === 'oauth' && isLocalClientOnlyMethod(m))) ? ' ⚠' : ''}
              </button>
            ))}
          </div>
        ) : null}
      </CommonCard>

      <CommonCard>
        {loadingMethods ? (
          <div style={{ fontSize: 13, color: 'var(--fc-text-secondary)', padding: '12px 0' }}>
            {t('正在读取该提供商的登录方式…')}
          </div>
        ) : (
          <>
            {(currentMethod?.instructions || currentMethod?.description) ? (
              <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)', lineHeight: 1.5 }}>
                {currentMethod.instructions || currentMethod.description}
              </div>
            ) : null}

            {desktopBrowserBlocked ? (
              <div className='fc-inner-block' style={{ fontSize: 12.5, color: 'var(--fc-danger)', lineHeight: 1.5 }}>
                {mobileLoginBlockedHint(t, mobileBlockedReason || 'plugin-side')}
                {mobileBlockedReason === 'plugin-side' && hasLegacyInAppLogin(selectedProvider) ? (
                  <div style={{ marginTop: 8 }}>
                    <button
                      type='button'
                      className='fc-btn is-primary is-sm is-pill'
                      disabled={busy}
                      onClick={() => void handleInAppBrowserLogin()}
                    >
                      {t('用 App 内登录页登录（替代插件自启浏览器）')}
                    </button>
                  </div>
                ) : null}
              </div>
            ) : methodUnavailableReason ? (
              <div className='fc-inner-block' style={{ fontSize: 12.5, color: 'var(--fc-danger)', lineHeight: 1.5 }}>
                {methodUnavailableReason}
              </div>
            ) : null}

            {!isMultiImport ? (
              <input
                type='text'
                className='fc-input'
                value={accountName}
                onChange={e => setAccountName(e.target.value)}
                placeholder={t('备注名称（选填）')}
              />
            ) : null}

            {isSmsMethod && currentMethod?.sms ? (
              <>
                <MobileSmsLogin
                  key={`${selectedProvider}:${methodIndex}`}
                  provider={selectedProvider}
                  methodIndex={methodIndex}
                  config={currentMethod.sms}
                  extraInputs={(() => {
                    const out: Record<string, string> = {}
                    for (const field of visiblePrompts) {
                      const key = field.key || field.name || ''
                      if (!key) continue
                      const fallback = field.default ?? field.defaultValue
                      if (inputs[key] !== undefined) out[key] = inputs[key]
                      else if (fallback !== undefined) out[key] = fallback
                    }
                    return out
                  })()}
                  remark={accountName}
                  disabled={Boolean(methodUnavailableReason)}
                  onFlowChange={(state, gateway) => { if (gateway) activeFlowBaseRef.current = gateway; setSmsFlow(state) }}
                  onSuccess={() => smsSuccessRef.current()}
                />
                {visiblePrompts.map((field, idx) => {
                  const key = field.key || field.name || `field_${idx}`
                  const def = field.default ?? field.defaultValue ?? ''
                  const val = inputs[key] !== undefined ? inputs[key] : def
                  const desc = (field.description ?? field.hint ?? '').trim()
                  const isOptional = field.optional === true || field.required === false
                  const lockedField = Boolean(smsFlow) || Boolean(methodUnavailableReason)
                  if (field.type === 'select' && field.options?.length) {
                    const label = field.options.find(opt => opt.value === val)?.label
                    return (
                      <div key={key} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--fc-text-secondary)' }}>
                          {field.label || key}{isOptional ? ` (${t('可选')})` : ''}
                        </span>
                        <PickerTrigger
                          valueLabel={label}
                          placeholder={t('请选择')}
                          disabled={lockedField}
                          onClick={() => setSelectFieldOpen(key)}
                          ariaLabel={field.label || key}
                        />
                        {desc ? <span style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)', lineHeight: 1.5 }}>{desc}</span> : null}
                        <PickerSheet
                          open={selectFieldOpen === key}
                          title={field.label || key}
                          searchable={field.options.length > 8}
                          options={field.options.map(opt => ({ value: opt.value, label: opt.label }))}
                          value={val}
                          onSelect={next => setInputs(prev => ({ ...prev, [key]: next }))}
                          onClose={() => setSelectFieldOpen('')}
                        />
                      </div>
                    )
                  }
                  return (
                    <div key={key} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                        <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--fc-text-secondary)' }}>
                          {field.label || key}{isOptional ? ` (${t('可选')})` : ''}
                        </span>
                        {isOptional && !field.secret ? (
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            {def && val !== def ? (
                              <button
                                type='button'
                                disabled={lockedField}
                                style={{ border: 0, background: 'transparent', padding: 0, fontSize: 11.5, color: 'var(--fc-primary)' }}
                                onClick={() => setInputs(prev => ({ ...prev, [key]: def }))}
                              >
                                {t('恢复默认')}
                              </button>
                            ) : null}
                            {val.length > 0 ? (
                              <button
                                type='button'
                                disabled={lockedField}
                                style={{ border: 0, background: 'transparent', padding: 0, fontSize: 11.5, color: 'var(--fc-text-secondary)' }}
                                onClick={() => setInputs(prev => ({ ...prev, [key]: '' }))}
                              >
                                {t('清空')}
                              </button>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                      <input
                        type={field.secret || field.type === 'password' ? 'password' : 'text'}
                        className='fc-input'
                        disabled={lockedField}
                        value={val}
                        onChange={e => setInputs(prev => ({ ...prev, [key]: e.target.value }))}
                        placeholder={field.placeholder || t('请输入 {label}', { label: field.label || key })}
                      />
                      {desc ? <span style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)', lineHeight: 1.5 }}>{desc}</span> : null}
                    </div>
                  )
                })}
              </>
            ) : (
              <>
                {visiblePrompts.map((field, idx) => {
                  const key = field.key || field.name || `field_${idx}`
                  const def = field.default ?? field.defaultValue ?? ''
                  const val = inputs[key] !== undefined ? inputs[key] : def
                  const desc = (field.description ?? field.hint ?? '').trim()
                  const isOptional = field.optional === true || field.required === false
                  if (field.type === 'select' && field.options?.length) {
                    const label = field.options.find(opt => opt.value === val)?.label
                    return (
                      <div key={key} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--fc-text-secondary)' }}>
                          {field.label || key}
                        </span>
                        <PickerTrigger
                          valueLabel={label}
                          placeholder={t('请选择')}
                          disabled={busy || Boolean(methodUnavailableReason)}
                          onClick={() => setSelectFieldOpen(key)}
                          ariaLabel={field.label || key}
                        />
                        <PickerSheet
                          open={selectFieldOpen === key}
                          title={field.label || key}
                          searchable={field.options.length > 8}
                          options={field.options.map(opt => ({ value: opt.value, label: opt.label }))}
                          value={val}
                          onSelect={next => setInputs(prev => ({ ...prev, [key]: next }))}
                          onClose={() => setSelectFieldOpen('')}
                        />
                      </div>
                    )
                  }
                  const promptType = field.type === 'select' ? 'select' : 'text'
                  const probe = {
                    key,
                    type: promptType as 'text' | 'select',
                    label: field.label || key,
                    placeholder: field.placeholder,
                  }
                  if (primaryCredential && primaryCredential.field === key) {
                    return (
                      <MobileCredentialField
                        key={`${selectedProvider}:${methodIdx}:${key}`}
                        label={field.label || key}
                        placeholder={field.placeholder}
                        spec={primaryCredential}
                        secret={field.secret !== false}
                        multiple
                        resetKey={`${selectedProvider}:${methodIdx}`}
                        value={val}
                        uploads={uploads}
                        disabled={busy || Boolean(methodUnavailableReason)}
                        onChange={next => setInputs(prev => ({ ...prev, [key]: next }))}
                        onUploads={setUploads}
                      />
                    )
                  }
                  if (multilineLoginPrompt(probe)) {
                    return (
                      <MobileCredentialField
                        key={`${selectedProvider}:${methodIdx}:${key}`}
                        label={field.label || key}
                        placeholder={field.placeholder}
                        spec={{
                          field: key,
                          accept: isKeyPairPemPrompt(probe) ? '.pem,.key,.pub,.txt' : '.json,.info,.txt',
                          maxBytes: NATIVE_TEXT_LIMIT,
                          binary: false,
                          declared: false,
                        }}
                        secret={field.secret !== false}
                        multiple={false}
                        resetKey={`${selectedProvider}:${methodIdx}`}
                        value={val}
                        disabled={busy || Boolean(methodUnavailableReason)}
                        onChange={next => setInputs(prev => ({ ...prev, [key]: next }))}
                      />
                    )
                  }
                  return (
                    <div key={key} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                        <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--fc-text-secondary)' }}>
                          {field.label || key}{isOptional ? ` (${t('可选')})` : ''}
                        </span>
                        {isOptional && !field.secret ? (
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            {def && val !== def ? (
                              <button
                                type='button'
                                disabled={busy || Boolean(methodUnavailableReason)}
                                style={{ border: 0, background: 'transparent', padding: 0, fontSize: 11.5, color: 'var(--fc-primary)' }}
                                onClick={() => setInputs(prev => ({ ...prev, [key]: def }))}
                              >
                                {t('恢复默认')}
                              </button>
                            ) : null}
                            {val.length > 0 ? (
                              <button
                                type='button'
                                disabled={busy || Boolean(methodUnavailableReason)}
                                style={{ border: 0, background: 'transparent', padding: 0, fontSize: 11.5, color: 'var(--fc-text-secondary)' }}
                                onClick={() => setInputs(prev => ({ ...prev, [key]: '' }))}
                              >
                                {t('清空')}
                              </button>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                      <input
                        type={field.secret || field.type === 'password' ? 'password' : 'text'}
                        className='fc-input'
                        disabled={busy || Boolean(methodUnavailableReason)}
                        value={val}
                        onChange={e => {
                          const next = e.currentTarget.value
                          setInputs(prev => ({ ...prev, [key]: next }))
                        }}
                        placeholder={field.placeholder || t('请输入 {label}', { label: field.label || key })}
                      />
                      {desc ? <span style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)', lineHeight: 1.5 }}>{desc}</span> : null}
                    </div>
                  )
                })}

                {requiresBundlePassword ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--fc-text-secondary)' }}>
                      {t('导出包口令')}
                    </span>
                    <input
                      type='password'
                      className='fc-input'
                      disabled={busy || Boolean(methodUnavailableReason)}
                      value={bundlePassword}
                      onChange={e => setBundlePassword(e.currentTarget.value)}
                      placeholder={t('请输入 zcode-switch 导出 .zsb 时设置的口令')}
                    />
                  </div>
                ) : null}

                {isOAuthMethod ? (
                  <>
                    {inAppAvailable && canRunLoginInSystemBrowser(currentMethod) ? (
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, padding: '4px 2px' }}>
                        <span style={{ fontSize: 13, color: 'var(--fc-text-secondary)' }}>
                          {t('用手机系统浏览器登录（需插件支持自动回调/轮询）')}
                        </span>
                        <CommonSwitch checked={systemBrowser} disabled={busy} onChange={setSystemBrowser} />
                      </div>
                    ) : null}
                    {!inAppAvailable && (<div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 10,
                        padding: '4px 2px',
                      }}
                    >
                      <span style={{ fontSize: 13, color: 'var(--fc-text-secondary)' }}>
                        {t('不自动打开浏览器')}
                      </span>
                      <CommonSwitch
                        checked={noAutoOpen}
                        disabled={busy}
                        onChange={setNoAutoOpen}
                      />
                    </div>)}
                    <button
                      type='button'
                      className='fc-btn is-primary'
                      disabled={busy || Boolean(methodUnavailableReason)}
                      onClick={handleStartOAuth}
                    >
                      <GlyphIcon name='link' size={16} />
                      <span>
                        {busy
                          ? t('正在发起登录…')
                          : noAutoOpen
                            ? t('获取授权链接')
                            : inAppAvailable && systemBrowser ? t('用系统浏览器登录')
                            : inAppAvailable && /独立浏览器/.test(currentMethod?.label || '') ? t('在 App 内登录') : (currentMethod?.label || t('获取授权链接并登录'))}
                      </span>
                    </button>
                  </>
                ) : (
                  <button
                    type='button'
                    className='fc-btn is-primary'
                    disabled={busy || Boolean(methodUnavailableReason)}
                    onClick={handleDirectSubmit}
                  >
                    <GlyphIcon name='check' size={16} />
                    <span>
                      {busy
                        ? t('提交中…')
                        : requiresBundlePassword
                          ? t('解密并导入')
                          : plannedAccountCount > 1
                            ? t('批量导入 {count} 个账号', { count: plannedAccountCount })
                            : t('保存并添加账号')}
                    </span>
                  </button>
                )}
              </>
            )}
          </>
        )}
      </CommonCard>

          <AddAccountSettingsPanel
            draft={addSettings}
            onChange={setAddSettings}
            proxyDraft={proxyDraft}
            onProxyDraftChange={setProxyDraft}
            uaEditable={addUaEditable}
            provider={selectedProvider}
            supportsUsage={addSupportsUsage}
            balanceQueryValues={balanceQueryValues}
            onBalanceQueryValuesChange={setBalanceQueryValues}
          />

          {!loginFlow && !isSmsMethod && statusMsg ? (
            <div className='fc-plugin-error' role='alert' style={{ marginTop: 8 }}>{statusMsg}</div>
          ) : null}

          {loginFlow && !isSmsMethod ? (
            <MobileInteractionPanel
              key={oauthFlowToken}
              onSaved={finishOAuth}
              flow={loginFlow}
              gatewayBase={loginBase}
              autoOpenInApp={!systemBrowser}
              method={currentMethod}
              statusMsg={statusMsg}
              onBusyChange={setBusy}
              onCancel={() => { clearSystemBrowserAuthPending(); cancelActiveFlow() }}
            />
          ) : null}
        </>
      )}
    </BottomSheet>
  )
}
