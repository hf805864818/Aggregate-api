import { useEffect, useRef, useState } from 'react'
import { compactRequestsDb, fetchGatewayConfig, fetchStorageInfo, saveGatewayConfig, type StorageSummary } from '../core/api'
import {
  fetchPluginCapacity,
  fetchPluginSettings,
  fetchUpdateProxy,
  savePluginSettings,
  type PluginCapacitySnapshot,
  type PluginSettings,
  type PluginSettingsPatch,
  type UpdateProxyState,
} from '../core/api-plugin-settings'
import { proxyDisplayLabel } from '../core/plugins-settings-model'
import { logout } from '../core/auth'
import { ApiError, probe, readPanelAuth } from '../core/client'
import { formatBytes, formatNumber } from '../core/format'
import { localeOptions, rawLocale, setLocale, t } from '../core/i18n'
import { resolveCanWrite } from '../core/plugin-store'
import { isChineseUnits, type UnitsPreference } from '../core/units'
import { baseLabel, isPackaged, nativePlatform, openExternalUrl, serverIdentity } from '../core/servers'
import { useLoginNoAutoOpen } from '../../../ui-shared/login-browser-prefs'
import { fetchPanelAccount } from '../core/settings-misc-api'
import {
  OFFICIAL_WEBSITE_URL,
  SOURCE_REPO_URL,
  setAccountListPref,
  type PanelAccount,
} from '../core/settings-misc'
import { useAccountListPrefs } from '../core/settings-account-prefs'
import { store, useStore, type ThemeMode } from '../core/store'
import {
  APP_VERSION,
  cancelApkDownload,
  canSelfUpdate,
  checkMobileUpdate,
  downloadApk,
  hasDownloadedApk,
  installDownloadedApk,
  resolveUpdatePageUrl,
  type DownloadProgress,
  type MobileUpdateInfo,
} from '../core/updater'
import {
  CommonCard,
  CommonScaffold,
  CommonSwitch,
  getTabMeta,
  ListGroup,
  ListItem,
  SectionHeader,
  SegmentedControl,
  TAB_CATALOG,
  TonalChip,
} from '../ui/components'
import { GlyphIcon } from '../ui/icons'
import { PickerSheet, PickerTrigger, type PickerOption } from '../ui/pickers'
import { GatewaySection } from './GatewaySection'
import { KeepAliveSection } from './KeepAliveSection'
import { LocalGatewaySection } from './LocalGatewaySection'
import { PluginStoreSection } from './PluginStoreSection'
import { ToolsSection } from './ToolsSection'
import { ProfileSettingsSection } from './ProfileSettingsSection'

const THEME_OPTIONS: ReadonlyArray<{ id: ThemeMode; label: string }> = [
  { id: 'system', label: '跟随系统' },
  { id: 'light', label: '浅色' },
  { id: 'dark', label: '深色' },
]

const UNITS_OPTIONS: ReadonlyArray<{ id: UnitsPreference; label: string }> = [
  { id: 'auto', label: '跟随设置' },
  { id: 'zh', label: '万 / 亿' },
  { id: 'en', label: 'k / M / B' },
]

/**
 * 更新通道的三档。后端存的是两个独立布尔（`stable` / `beta`），
 * 但「两个都关」会被 `plugin_host::settings::configure` 拒绝
 * （「至少需要关注正式版或 beta 版中的一个通道」），所以界面上只给三档，
 * 不暴露「都不选」这个非法态。
 */
type ChannelChoice = 'stable' | 'beta' | 'both'

function channelChoiceOf(settings: PluginSettings | null): ChannelChoice {
  if (!settings) return 'stable'
  if (settings.stable && settings.beta) return 'both'
  return settings.beta ? 'beta' : 'stable'
}

function channelPatchOf(choice: ChannelChoice): { stable: boolean; beta: boolean } {
  if (choice === 'both') return { stable: true, beta: true }
  if (choice === 'beta') return { stable: false, beta: true }
  return { stable: true, beta: false }
}

export function SettingsView({ active = true }: { active?: boolean }) {
  const {
    server,
    servers,
    packaged,
    theme,
    unitsPref,
    gatewayLocale,
    navTabs,
    session,
    loading,
    sessionError,
    mobileUpdate,
    revision,
    sheet,
    refreshSeq,
  } = useStore()
  const currentLocale = rawLocale()
  /**
   * 当前是不是管理员身份。
   *
   * 判定只用一件事：本地有没有面板会话令牌（`readPanelAuth().access`）。只用 API Key
   * 登录的用户没有这份令牌 —— 他们能调模型，但插件安装、接入方式这类写操作在网关侧
   * 要面板会话，之前设置页没有入口，用户只能卡在 403 上。这里读的是 localStorage，
   * 登录 / 退出都会走 store 的 refresh / clearCredentials，组件随之重渲染重读。
   */
  const adminSession = Boolean(readPanelAuth()?.access)
  /**
   * 能不能写**插件设置** = 面板会话 **或** `role=admin` 的网关 Key。
   *
   * 这里不能用上面的 `adminSession`：网关的插件写入口（`may_write`）认两种凭据，
   * 只用 admin Key 登录的用户**没有**会话令牌，但在服务端是能写的。旧代码拿
   * 「有没有会话」当唯一判据，把这批人整节画成只读 —— 能看到值却改不了，和服务端
   * 口径对不上。判定本身（`GET /api/keys` 探测 + 60 秒内存缓存）在
   * `core/plugin-store.ts::resolveCanWrite`，商店页用的是同一个入口。
   *
   * 初始值取 `adminSession`：有会话时不必等探测；没有时先按不可写画，探测回来再解锁
   * （多灰几百毫秒，好过让 user Key 点出一次 403）。
   */
  const [canWritePluginSettings, setCanWritePluginSettings] = useState(adminSession)
  useEffect(() => {
    let cancelled = false
    setCanWritePluginSettings(adminSession)
    void resolveCanWrite()
      .then(next => {
        if (!cancelled) setCanWritePluginSettings(next)
      })
      .catch(() => {
        // 数据层已把失败收口成「不可写」；这里再兜一次，免得探测函数自己坏掉时
        // 开关永远灰着。
        if (!cancelled) setCanWritePluginSettings(adminSession)
      })
    return () => {
      cancelled = true
    }
  }, [adminSession, revision, server?.id])
  const [loginNoAutoOpen, setLoginNoAutoOpen] = useLoginNoAutoOpen()
  const [newAccountsDisabled, setNewAccountsDisabled] = useState(false)
  const [newAccountsDisabledBusy, setNewAccountsDisabledBusy] = useState(false)
  const [langPickerOpen, setLangPickerOpen] = useState(false)
  const [storage, setStorage] = useState<StorageSummary | null>(null)
  const [panelAccount, setPanelAccount] = useState<PanelAccount | null>(null)
  const accountPrefs = useAccountListPrefs()
  const [compacting, setCompacting] = useState(false)
  const [probing, setProbing] = useState(false)
  const [gatewayVer, setGatewayVer] = useState<string>('')
  const configFetchedAtRef = useRef(0)
  const configRefreshSeqRef = useRef(-1)
  const metaFetchedAtRef = useRef(0)
  const metaRefreshSeqRef = useRef(-1)

  // 插件设置：三个接口各管一段（详见 core/api-plugin-settings.ts 的模块头）
  const [pluginSettings, setPluginSettings] = useState<PluginSettings | null>(null)
  const [pluginCapacity, setPluginCapacity] = useState<PluginCapacitySnapshot | null>(null)
  const [updateProxy, setUpdateProxy] = useState<UpdateProxyState | null>(null)
  const [pluginError, setPluginError] = useState('')
  const [pluginSaving, setPluginSaving] = useState(false)
  /** 从插件设置弹层（检查计划 / 运行容量 / 出网代理 / Bun）返回后重读一次。 */
  const [pluginReload, setPluginReload] = useState(0)
  const previousSheetKind = useRef<string | null>(null)
  const updateCheckGeneration = useRef(0)
  /**
   * 这一节对当前身份**不开放**（读路径 403）。
   *
   * 安全侧收窄 `role=user` 的读豁免后，`/api/plugins/settings` 与
   * `/api/plugins/capacity` 都不在显式路径表里 —— 全局配置不给只读 Key 看。
   * 这是设计，不是故障：所以不往 `pluginError` 里塞红字，改用 `pluginLocked`
   * 画成锁定态（中性说明 + 登录入口）。
   */
  const [pluginLocked, setPluginLocked] = useState(false)

  const [updatePhase, setUpdatePhase] = useState<
    'idle' | 'checking' | 'latest' | 'available' | 'downloading' | 'downloaded'
  >('idle')
  const [updateInfo, setUpdateInfo] = useState<MobileUpdateInfo | null>(null)
  const [dlProgress, setDlProgress] = useState<DownloadProgress | null>(null)
  const [updateErr, setUpdateErr] = useState('')
  const platform = nativePlatform()
  const selfUpdate = canSelfUpdate()

  useEffect(() => {
    if (!active || !session) return
    const now = Date.now()
    if (
      configRefreshSeqRef.current === refreshSeq
      && configFetchedAtRef.current > 0
      && now - configFetchedAtRef.current < 60_000
    ) {
      return
    }
    configRefreshSeqRef.current = refreshSeq
    configFetchedAtRef.current = now
    const controller = new AbortController()
    fetchGatewayConfig(controller.signal)
      .then(cfg => setNewAccountsDisabled(cfg?.newAccountsDisabledByDefault === true))
      .catch(() => {})
    return () => controller.abort()
  }, [active, session, server, refreshSeq])

  async function toggleNewAccountsDisabled(next: boolean) {
    if (!session || newAccountsDisabledBusy) return
    const prev = newAccountsDisabled
    setNewAccountsDisabled(next)
    setNewAccountsDisabledBusy(true)
    try {
      const saved = await saveGatewayConfig({ newAccountsDisabledByDefault: next })
      const val = typeof saved?.newAccountsDisabledByDefault === 'boolean' ? saved.newAccountsDisabledByDefault : next
      setNewAccountsDisabled(val)
      store.toast(val ? t('已开启：新导入/添加的账号将默认设为禁用') : t('已关闭：新导入/添加的账号将默认启用'))
    } catch (error) {
      setNewAccountsDisabled(prev)
      store.toast(t('保存失败：{message}', { message: error instanceof Error ? error.message : String(error) }))
    } finally {
      setNewAccountsDisabledBusy(false)
    }
  }

  useEffect(() => {
    void hasDownloadedApk().then(res => {
      if (res.exists) setUpdatePhase('downloaded')
    })
  }, [])

  useEffect(() => {
    if (!mobileUpdate) {
      setUpdateInfo(null)
      setUpdatePhase(prev => (prev === 'available' || prev === 'latest' ? 'idle' : prev))
      return
    }
    setUpdateInfo(mobileUpdate)
    setUpdatePhase(prev => {
      if (prev === 'downloading' || prev === 'downloaded' || prev === 'checking') return prev
      if (mobileUpdate.hasUpdate === true) return 'available'
      if (mobileUpdate.hasUpdate === false) return 'latest'
      return prev
    })
  }, [mobileUpdate])

  useEffect(() => {
    if (!active || !server?.base) return
    const now = Date.now()
    if (
      metaRefreshSeqRef.current === refreshSeq
      && metaFetchedAtRef.current > 0
      && now - metaFetchedAtRef.current < 60_000
    ) {
      return
    }
    metaRefreshSeqRef.current = refreshSeq
    metaFetchedAtRef.current = now
    const controller = new AbortController()
    const id = serverIdentity()
    fetchStorageInfo(controller.signal)
      .then(info => {
        if (serverIdentity() === id) setStorage(info)
      })
      .catch(() => {})
    probe(server.base)
      .then(res => {
        if (serverIdentity() === id && res.version) setGatewayVer(res.version)
      })
      .catch(() => {})
    return () => controller.abort()
  }, [active, refreshSeq, server?.base])

  // 弹层关闭时重读插件设置：弹层里改过的值（容量 / 检查计划 / 出网代理 / Bun）
  // 必须立刻反映到这一节的副标题上，不能等切服务器或刷新会话。
  useEffect(() => {
    const kind = sheet?.kind ?? null
    const previous = previousSheetKind.current
    previousSheetKind.current = kind
    if (previous && previous.startsWith('plugin-') && !kind) {
      setPluginReload(value => value + 1)
    }
  }, [sheet])

  useEffect(() => {
    const controller = new AbortController()
    const id = serverIdentity()
    if (!server?.base) return
    fetchPanelAccount(controller.signal)
      .then(info => {
        if (serverIdentity() === id) setPanelAccount(info)
      })
      .catch(() => {
        if (serverIdentity() === id) setPanelAccount(null)
      })
    return () => controller.abort()
  }, [revision, server?.base, session])

  /**
   * 插件设置 / 运行容量 / 更新出网线路：三条只读来源并行取。
   *
   * 用 `allSettled` 而不是 `all`：这三者鉴权面不同，拿只读 Key 时
   * `/api/plugins/settings` 的读路径能过，但某些网关会连带把容量接口挡掉。
   * 任一失败只让对应的行显示「—」，整节仍然成立，错误单独一行提示。
   */
  useEffect(() => {
    const controller = new AbortController()
    const id = serverIdentity()
    if (!server?.base) return
    setPluginError('')
    void Promise.allSettled([
      fetchPluginSettings(controller.signal),
      fetchPluginCapacity(controller.signal),
      fetchUpdateProxy(controller.signal),
    ]).then(([settingsRes, capacityRes, proxyRes]) => {
      if (serverIdentity() !== id) return
      if (settingsRes.status === 'fulfilled') {
        setPluginSettings(settingsRes.value)
        setPluginLocked(false)
      } else {
        // 401 / 403 = 只读 Key 看不到全局插件配置（或会话已过期）：走锁定态，不报错。
        // 两种的唯一出路都是「用管理员账号登录」，所以合在一处（见 `pluginLocked`）。
        const reason = settingsRes.reason
        const denied =
          reason instanceof ApiError && (reason.status === 403 || reason.status === 401)
        setPluginLocked(denied)
        setPluginError(
          denied
            ? ''
            : reason instanceof Error
              ? reason.message
              : t('读取插件设置失败'),
        )
      }
      if (capacityRes.status === 'fulfilled') setPluginCapacity(capacityRes.value)
      if (proxyRes.status === 'fulfilled') setUpdateProxy(proxyRes.value)
    })
    return () => controller.abort()
  }, [revision, server?.base, pluginReload])

  /**
   * 写插件设置：面板会话或 `role=admin` 的 Key 都行，服务端 `write_denied` 是同一道闸。
   *
   * 判据用 `canWritePluginSettings`（见上），不是 `adminSession` —— 否则 admin Key
   * 用户界面能点、请求发不出去。
   */
  const applyPluginSettings = async (
    patch: PluginSettingsPatch,
    successText: string,
  ) => {
    // 没读到当前值就写，等于拿「界面上显示的默认档」覆盖真实配置
    // （通道那两个布尔是 patch 语义，不是「保持不变」），所以先等首屏读完。
    if (!canWritePluginSettings || pluginLocked || pluginSaving || !pluginSettings) return
    setPluginSaving(true)
    try {
      const saved = await savePluginSettings(patch)
      setPluginSettings(saved)
      if (saved.saved === false) {
        store.toast(t('设置已生效，但写入磁盘失败（重启后会恢复原设置）'), 'danger')
      } else {
        store.toast(successText, 'success')
      }
    } catch (err) {
      store.toast(err instanceof Error ? err.message : t('保存失败'), 'danger')
    } finally {
      setPluginSaving(false)
    }
  }

  const handleCompactDb = async () => {
    if (compacting) return
    setCompacting(true)
    try {
      await compactRequestsDb()
      store.toast('数据库压缩整理完成', 'success')
      const fresh = await fetchStorageInfo().catch(() => null)
      if (fresh) setStorage(fresh)
    } catch (err) {
      store.toast(err instanceof Error ? err.message : '压缩失败', 'danger')
    } finally {
      setCompacting(false)
    }
  }

  const handleCheckGateway = async () => {
    if (!server?.base || probing) return
    setProbing(true)
    try {
      const res = await probe(server.base)
      if (res.ok) {
        if (res.version) setGatewayVer(res.version)
        store.toast(
          `网关在线${res.version ? ` v${res.version}` : ''} · 延迟 ${res.latencyMs ?? 1} ms`,
          'success',
        )
      } else {
        store.toast('无法连接网关，请检查服务器地址', 'danger')
      }
    } finally {
      setProbing(false)
    }
  }

  const updatePageUrl = resolveUpdatePageUrl(updateInfo?.pageUrl, {
    platform,
    version: updateInfo?.latestVersion,
    prerelease: updateInfo?.prerelease,
  })
  const hasDirectIpa = platform === 'ios' && Boolean(updateInfo?.asset?.url)
  const iosNativeUpdate = platform === 'ios' && selfUpdate

  const handleCheckAppUpdate = async () => {
    if (updatePhase === 'checking' || updatePhase === 'downloading') return
    const generation = ++updateCheckGeneration.current
    setUpdatePhase('checking')
    setUpdateErr('')
    try {
      const res = await checkMobileUpdate()
      if (generation !== updateCheckGeneration.current) return
      setUpdateInfo(res)
      store.setMobileUpdate(res)
      const hasNew = res.hasUpdate === true
      setUpdatePhase(hasNew ? 'available' : res.hasUpdate === false ? 'latest' : 'idle')
      if (res.hasUpdate === false) store.toast('当前已是最新版本', 'success')
      else if (res.noAsset) store.toast(`发现新版本 ${res.latestVersion || ''}，但当前发布暂无可直接安装的安装包`, 'info')
      else if (res.hasUpdate === null) store.toast('暂未发现适配当前设备的安装包', 'info')
    } catch (err) {
      if (generation !== updateCheckGeneration.current) return
      // A2A-UPDATE-FIX：失败不能用旧检查结果继续冒充当前可用更新/红点。
      const message = err instanceof Error ? err.message : '检查更新失败'
      setUpdateErr(message)
      if (updatePhase !== 'downloaded') {
        setUpdateInfo(null)
        store.setMobileUpdate(null)
        setUpdatePhase('idle')
      }
      store.toast(message, 'danger')
    }
  }

  const handleOpenExternalUpdate = () => {
    const target = hasDirectIpa ? updateInfo?.asset?.url : updatePageUrl
    void openExternalUrl(target || updatePageUrl)
  }

  const handleDownloadApk = async () => {
    const url = updateInfo?.asset?.url
    if (!url) {
      void openExternalUrl(resolveUpdatePageUrl(updateInfo?.pageUrl))
      return
    }
    setUpdatePhase('downloading')
    setUpdateErr('')
    setDlProgress({ received: 0, total: updateInfo.asset?.size || 0, percent: -1 })
    try {
      await downloadApk(url, p => setDlProgress(p))
      setUpdatePhase('downloaded')
      store.toast(platform === 'ios' ? 'IPA 下载完成并通过 SHA-256 校验，可点「分享安装」' : '新版本安装包下载完成', 'success')
    } catch (err) {
      setUpdateErr(err instanceof Error ? err.message : '下载失败')
      setUpdatePhase('available')
    } finally {
      setDlProgress(null)
    }
  }

  const handleInstallApk = async () => {
    setUpdateErr('')
    try {
      const res = await installDownloadedApk()
      if (res === 'needs_permission') {
        store.toast('请授予「安装未知来源应用」权限后再次点击安装', 'info')
      } else {
        store.toast('正在打开系统安装器…', 'success')
      }
    } catch (err) {
      setUpdateErr(err instanceof Error ? err.message : '安装失败')
      const cached = await hasDownloadedApk()
      if (!cached.exists) {
        setUpdatePhase(updateInfo?.hasUpdate === true ? 'available' : 'idle')
      }
    }
  }

  const handleLogout = async () => {
    const result = await logout()
    if (!result.ok && !isPackaged()) {
      store.toast(result.error || '退出网关会话失败，请重试', 'danger')
      return
    }
    store.clearCredentials()
    store.toast(result.ok ? '已退出当前网关会话' : (result.error || '本地已退出，网关会话未确认'), result.ok ? 'info' : 'danger')
  }

  const hiddenTabs = TAB_CATALOG.filter(item => !navTabs.includes(item.id))
  const localeList: PickerOption[] = [
    { value: 'auto', label: t('跟随系统') },
    ...localeOptions().map(item => ({ value: item.code, label: item.label })),
  ]
  const currentLocaleLabel = localeList.find(o => o.value === currentLocale)?.label || t('跟随系统')
  const chineseActive = isChineseUnits()

  /* ─── 插件设置：派生显示值 ─────────────────────────────── */

  const channelChoice = channelChoiceOf(pluginSettings)
  const channelOptions: ReadonlyArray<{ id: ChannelChoice; label: string }> = [
    { id: 'stable', label: t('正式版') },
    { id: 'beta', label: t('Beta 版') },
    { id: 'both', label: t('正式版 + Beta 版') },
  ]
  const channelLabel = channelOptions.find(o => o.id === channelChoice)?.label || '—'
  const checkPlanLabel = pluginSettings
    ? pluginSettings.autoCheck
      ? t('每 {n} 分钟', { n: pluginSettings.interval })
      : t('已关闭自动检查')
    : '—'
  const capacityLimit = pluginCapacity?.effective?.conversations
  const capacityLabel =
    typeof capacityLimit === 'number' ? t('对话并发 {n}', { n: capacityLimit }) : '—'
  const egressLabel = proxyDisplayLabel(updateProxy?.proxy ?? null, t)
  const channelFollowsApp = pluginSettings?.channelMode === 'follow'
  const checkFollowsApp = pluginSettings?.checkMode === 'follow'
  /**
   * 「插件」这一节能不能改 = 身份够（面板会话或 admin Key）**且**读路径没被 403 锁掉。
   *
   * 两个条件是两件事：`canWritePluginSettings` 说的是「你有写凭据」，
   * `pluginLocked` 说的是「服务端连这一节的读都不给你」。只看前者会在只读 Key 上
   * 画出一排可点的控件，点下去才是 403。
   */
  const pluginEditable = canWritePluginSettings && !pluginLocked
  const navSummary = navTabs.map(id => t(getTabMeta(id).label)).join(' · ')

  return (
    <CommonScaffold title={t('设置')}>
      {hiddenTabs.length > 0 ? (
        <>
          <SectionHeader title={t('更多功能')} />
          <ListGroup>
            {hiddenTabs.map(item => (
              <ListItem
                key={item.id}
                icon={item.icon}
                title={t(item.label)}
                subtitle={t(item.subtitle)}
                chevron
                onClick={() => store.setTab(item.id)}
              />
            ))}
          </ListGroup>
        </>
      ) : null}

      <SectionHeader
        title='网关连接'
        trailing={
          packaged && servers.length > 1 ? (
            <span style={{ fontSize: 12, color: 'var(--fc-text-tertiary)' }}>
              已存 {servers.length} 台
            </span>
          ) : null
        }
      />
      <ListGroup>
        <ListItem
          icon='server'
          title={server?.name || (server?.base ? baseLabel(server.base) : '未配置服务器')}
          subtitle={server?.base || '点击添加网关服务器地址'}
          trailing={
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <TonalChip
                tone={
                  sessionError
                    ? 'danger'
                    : loading
                      ? 'primary'
                      : session
                        ? 'success'
                        : 'neutral'
                }
              >
                {sessionError ? '离线' : loading ? '连接中' : session ? '在线' : '未连接'}
              </TonalChip>
              <button
                type='button'
                className='fc-btn is-sm is-pill'
                disabled={probing}
                onClick={e => {
                  e.stopPropagation()
                  void handleCheckGateway()
                }}
              >
                {probing ? '测速中' : '测速'}
              </button>
            </div>
          }
          chevron={packaged}
          onClick={() => packaged && store.openSheet({ kind: 'servers' })}
        />
      </ListGroup>

      <SectionHeader title={t('管理面板身份')} />
      <ListGroup>
        <ListItem
          icon='shield'
          title={t('管理面板会话')}
          subtitle={
            adminSession
              ? t('已登录，可安装插件、修改接入方式')
              : t('只能调用模型；安装插件、改接入方式需要管理员会话')
          }
          trailing={
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <TonalChip tone={adminSession ? 'success' : 'neutral'}>
                {adminSession ? t('管理员') : t('仅 API Key')}
              </TonalChip>
              {adminSession ? null : (
                <button
                  type='button'
                  className='fc-btn is-primary is-sm is-pill'
                  onClick={event => {
                    event.stopPropagation()
                    store.openAuth()
                  }}
                >
                  {t('登录管理面板')}
                </button>
              )}
            </div>
          }
          onClick={adminSession ? undefined : () => store.openAuth()}
        />
        <ListItem
          icon='shield'
          title={t('管理员账号')}
          subtitle={
            panelAccount
              ? panelAccount.registered
                ? t('用户名：{username}', { username: panelAccount.username || '—' })
                : t('尚未注册管理员')
              : t('查看管理员用户名与重置管理员说明')
          }
          trailing={
            panelAccount?.registered ? (
              <TonalChip tone={panelAccount.loginEnabled ? 'success' : 'neutral'}>
                {panelAccount.loginEnabled ? t('已启用登录') : t('已关闭登录')}
              </TonalChip>
            ) : null
          }
          chevron
          onClick={() => store.openSheet({ kind: 'admin-account' })}
        />
        <ListItem
          icon='shield'
          title={t('机器人校验')}
          subtitle={t('登录 / 注册的 ALTCHA 或 Cloudflare Turnstile 校验')}
          chevron
          onClick={() => store.openSheet({ kind: 'captcha' })}
        />
      </ListGroup>

      {/* A2A-PANEL-FIX：网页沿用当前网关，不提供原生接入向导。 */}
      {packaged && <ProfileSettingsSection />}

      <GatewaySection />

      {packaged && <LocalGatewaySection />}

      {packaged && <KeepAliveSection />}

      <PluginStoreSection />

      <ToolsSection />

      {/*
        插件设置：手机端只留「看一眼 + 改两个开关」。
        桌面端那 7 个面板里，Bun 运行环境、运行容量调参、出网代理编辑三项
        在手机上既没有对应对象（本机进程 / 端口 / Clash 监听器都不在这里），
        误改的代价也高，所以只读展示并标注「需在桌面端修改」。
      */}
      <SectionHeader
        title={t('插件')}
        trailing={
          pluginSaving ? (
            <span style={{ fontSize: 12, color: 'var(--fc-text-tertiary)' }}>{t('保存中…')}</span>
          ) : null
        }
      />

      <CommonCard>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span className='fc-list-icon-well'>
              <GlyphIcon name='repeat' size={18} />
            </span>
            <span style={{ fontSize: 14.5, fontWeight: 600 }}>{t('更新通道')}</span>
          </div>
          {channelFollowsApp ? <TonalChip tone='neutral'>{t('跟随软件')}</TonalChip> : null}
        </div>

        {pluginEditable ? (
          <>
            <SegmentedControl
              inCard
              options={channelOptions}
              value={channelChoice}
              onChange={next =>
                void applyPluginSettings(channelPatchOf(next), t('插件设置已保存'))
              }
            />
            {channelFollowsApp ? null : (
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                <span style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
                  {t('单独设置')}
                </span>
                <button
                  type='button'
                  className='fc-btn is-tonal is-sm is-pill'
                  disabled={pluginSaving}
                  onClick={() => void applyPluginSettings({ channelMode: 'follow' }, t('插件设置已保存'))}
                >
                  {t('改为跟随软件')}
                </button>
              </div>
            )}
          </>
        ) : (
          <div style={{ fontSize: 13, color: 'var(--fc-text-secondary)' }}>{channelLabel}</div>
        )}

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            paddingTop: 4,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span className='fc-list-icon-well'>
              <GlyphIcon name='refresh' size={18} />
            </span>
            <span style={{ fontSize: 14.5, fontWeight: 600 }}>{t('自动更新')}</span>
          </div>
          {pluginEditable ? (
            <CommonSwitch
              checked={Boolean(pluginSettings?.autoUpdate)}
              disabled={pluginSaving || !pluginSettings}
              onChange={next =>
                void applyPluginSettings({ autoUpdate: next }, t('插件设置已保存'))
              }
            />
          ) : (
            <TonalChip tone={pluginSettings?.autoUpdate ? 'success' : 'neutral'}>
              {pluginSettings?.autoUpdate ? t('已开启') : t('已关闭')}
            </TonalChip>
          )}
        </div>
        {pluginLocked ? (
          // 读路径 403：这一节对只读 Key 不开放。中性说明 + 下一步，不打红字。
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
            }}
          >
            <span style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)' }}>
              {t('这些设置需要管理员会话或管理员 Key')}
            </span>
            <button
              type='button'
              className='fc-btn is-tonal is-sm is-pill'
              onClick={() => store.openAuth()}
            >
              {t('用管理员账号登录')}
            </button>
          </div>
        ) : pluginEditable ? null : (
          <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
            {t('需要管理员会话或管理员 Key')}
          </div>
        )}
      </CommonCard>

      {/*
        写能力入口（N-16 + S-88）：检查计划 / 运行容量上限 / 出网代理 / Bun 运行环境。
        点开对应底部弹层；弹层内按当前身份再判一次读写（只读 Key 读 403 时画锁定态），
        关闭后由上面的 `pluginReload` 重读本节副标题。
      */}
      <ListGroup>
        <ListItem
          icon='clock'
          title={t('检查计划')}
          subtitle={checkPlanLabel}
          chevron
          onClick={() => store.openSheet({ kind: 'plugin-check' })}
          trailing={
            checkFollowsApp ? <TonalChip tone='neutral'>{t('跟随软件')}</TonalChip> : null
          }
        />
        <ListItem
          icon='activity'
          title={t('运行容量上限')}
          subtitle={capacityLabel}
          chevron
          onClick={() => store.openSheet({ kind: 'plugin-capacity' })}
        />
        <ListItem
          icon='globe'
          title={t('当前出网代理')}
          subtitle={egressLabel}
          chevron
          onClick={() => store.openSheet({ kind: 'plugin-proxy' })}
        />
        <ListItem
          icon='terminal'
          title={t('Bun 运行环境')}
          subtitle={t('第三方脚本插件使用的 Bun 运行时')}
          chevron
          onClick={() => store.openSheet({ kind: 'plugin-bun' })}
        />
      </ListGroup>

      {pluginError ? (
        <div style={{ fontSize: 12.5, color: 'var(--fc-danger)' }}>{pluginError}</div>
      ) : null}

      <SectionHeader title='监控与转发' />
      <ListGroup>
        <ListItem
          icon='spark'
          title={t('Agent 配置')}
          subtitle={t('查看网关所在机的 AI 客户端，编辑模型配置、提示词、Skill 与 MCP 并预览写入')}
          chevron
          onClick={() => store.openSheet({ kind: 'agent-config' })}
        />
        <ListItem
          icon='activity'
          title='请求日志'
          subtitle={
            storage?.database?.requests !== undefined
              ? `已记录 ${formatNumber(storage.database.requests)} 条下游调用明细`
              : '查看每次模型调用的状态码、耗时与 Token'
          }
          chevron
          onClick={() => store.openSheet({ kind: 'requests' })}
        />
        <ListItem
          icon='terminal'
          title='运行日志'
          subtitle='查看网关系统事件与开启调试日志'
          chevron
          onClick={() => store.openSheet({ kind: 'logs' })}
        />
        <ListItem
          icon='sliders'
          title='转发与超时参数'
          subtitle='自动续写、失败重试次数、连接超时与协议兼容开关'
          chevron
          onClick={() => store.openSheet({ kind: 'forwarding-config' })}
        />
        <ListItem
          icon='link'
          title={t('文档')}
          subtitle={t('接口地址、鉴权规则、模型能力与请求示例')}
          chevron
          onClick={() => store.openSheet({ kind: 'docs' })}
        />
        <ListItem
          icon='globe'
          title={t('网络代理')}
          subtitle={t('管理出站代理池、测试连通性与查看账号占用')}
          chevron
          onClick={() => store.openSheet({ kind: 'proxies' })}
        />
        <ListItem
          icon='edit'
          title={t('系统提示词')}
          subtitle={t('多条件提示词规则、兜底正文、命中测试与网关自带提示词')}
          chevron
          onClick={() => store.openSheet({ kind: 'prompt-rules' })}
        />
        <ListItem
          icon='clock'
          title={t('余额查询调度')}
          subtitle={t('调用后快速补查、空闲账号自动降频、禁用账号策略与同出口错峰')}
          chevron
          onClick={() => store.openSheet({ kind: 'usage-schedule' })}
        />
        <ListItem
          icon='bell'
          title='系统通知'
          subtitle='登录成功/失败提醒、自动签到失败通知（Webhook / Telegram / Bark）'
          chevron
          onClick={() => store.openSheet({ kind: 'notifications' })}
        />
        <ListItem
          icon='dollar'
          title='模型计价与汇率'
          subtitle='自定义模型单价、同款参考、提供商倍率及美元/人民币切换'
          chevron
          onClick={() => store.openSheet({ kind: 'pricing' })}
        />
      </ListGroup>

      <SectionHeader title='外观与偏好' />
      <CommonCard>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span className='fc-list-icon-well'>
            <GlyphIcon name='moon' size={18} />
          </span>
          <span style={{ fontSize: 14.5, fontWeight: 600 }}>界面主题</span>
        </div>
        <SegmentedControl
          inCard
          options={THEME_OPTIONS}
          value={theme}
          onChange={next => store.setTheme(next)}
        />

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            paddingTop: 4,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span className='fc-list-icon-well'>
              <GlyphIcon name='globe' size={18} />
            </span>
            <span style={{ fontSize: 14.5, fontWeight: 600 }}>{t('界面语言')}</span>
          </div>
          <PickerTrigger
            inList
            valueLabel={currentLocaleLabel}
            onClick={() => setLangPickerOpen(true)}
            ariaLabel={t('界面语言')}
          />
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingTop: 6 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <span className='fc-list-icon-well'>
                <GlyphIcon name='database' size={18} />
              </span>
              <span style={{ fontSize: 14.5, fontWeight: 600 }}>{t('数据单位')}</span>
            </div>
            <span style={{ fontSize: 12, color: 'var(--fc-text-tertiary)' }}>
              {unitsPref === 'auto'
                ? gatewayLocale
                  ? `${t('数据库')}: ${chineseActive ? '万/亿' : 'k/M/B'}`
                  : chineseActive
                    ? '万 / 亿'
                    : 'k / M / B'
                : chineseActive
                  ? '万 / 亿'
                  : 'k / M / B'}
            </span>
          </div>
          <SegmentedControl
            inCard
            options={UNITS_OPTIONS.map(o => ({ id: o.id, label: t(o.label) }))}
            value={unitsPref}
            onChange={next => store.setUnitsPref(next)}
          />
        </div>
      </CommonCard>

      <ListGroup>
        <ListItem
          icon='globe'
          title={t('品牌设置')}
          subtitle={t('自定义网站和应用界面中显示的名称与 Logo')}
          chevron
          onClick={() => store.openSheet({ kind: 'branding' })}
        />
        <ListItem
          icon='link'
          title={t('使用系统浏览器时不自动打开')}
          subtitle={t('仅生成只读授权链接供复制，不自动跳转浏览器')}
          trailing={
            <CommonSwitch
              checked={loginNoAutoOpen}
              onChange={setLoginNoAutoOpen}
            />
          }
        />
        {session ? (
          <ListItem
            icon='shield'
            title={t('新导入/添加的账号默认设为禁用')}
            subtitle={t('不自动查余额、签到或转发，配好独立代理后再手动启用')}
            trailing={
              <CommonSwitch
                checked={newAccountsDisabled}
                disabled={newAccountsDisabledBusy}
                onChange={next => void toggleNewAccountsDisabled(next)}
              />
            }
          />
        ) : null}
        <ListItem
          icon='sliders'
          title={t('自定义底部导航栏')}
          subtitle={navSummary}
          chevron
          onClick={() => store.openSheet({ kind: 'nav-customizer' })}
        />
        <ListItem
          icon='accounts'
          title={t('积分合计只统计当前筛选出来的账号')}
          subtitle={t('分组头部的可用合计按当前筛选 / 搜索后可见的账号计算，不受分页影响')}
          trailing={
            <CommonSwitch
              checked={accountPrefs.groupTotalFiltered}
              onChange={next => {
                setAccountListPref('groupTotalFiltered', next)
              }}
            />
          }
        />
        <ListItem
          icon='eye-off'
          title={t('隐藏账号名（显示成星号）')}
          subtitle={t('账号列表中的名称与邮箱显示为星号')}
          trailing={
            <CommonSwitch
              checked={accountPrefs.namesHidden}
              onChange={next => {
                setAccountListPref('namesHidden', next)
              }}
            />
          }
        />
        {!packaged ? (
          <ListItem
            icon='monitor'
            title={t('切换到桌面版网页')}
            subtitle={t('在电脑版完整管理界面中打开当前网关')}
            chevron
            onClick={() => {
              const w = window.innerWidth || document.documentElement.clientWidth || 0
              const h = window.innerHeight || document.documentElement.clientHeight || 0
              const coarse = Boolean(window.matchMedia?.('(pointer: coarse)').matches)
              const narrowNow = (w > 0 && w <= 767) || (coarse && h > 0 && h <= 500)
              try { sessionStorage.removeItem('agent2api.autoMobile') } catch { /* ignore */ }
              if (narrowNow) {
                try { localStorage.setItem('agent2api.uiView', 'desktop') } catch { /* ignore */ }
                window.location.href = '/?view=desktop'
              } else {
                try { localStorage.removeItem('agent2api.uiView') } catch { /* ignore */ }
                window.location.href = '/'
              }
            }}
          />
        ) : null}
      </ListGroup>

      <PickerSheet
        open={langPickerOpen}
        title={t('选择界面语言')}
        options={localeList}
        value={currentLocale}
        onSelect={next => setLocale(next)}
        onClose={() => setLangPickerOpen(false)}
      />

      <SectionHeader title={t('安全')} />
      <ListGroup>
        <ListItem
          icon='shield'
          title={t('隐私脱敏')}
          subtitle={t('脱敏开关、默认动作、检测类别、保密词、白名单、自定义规则与实时预览')}
          chevron
          onClick={() => store.openSheet({ kind: 'privacy' })}
        />
        <ListItem
          icon='sliders'
          title={t('关键词替换')}
          subtitle={t('编辑替换词表、匹配方式、消息角色、应用提供商与恢复默认词表')}
          chevron
          onClick={() => store.openSheet({ kind: 'sanitize' })}
        />
      </ListGroup>

      <SectionHeader title={t('文档与帮助')} />
      <ListGroup>
        <ListItem
          icon='cube'
          title={t('提供商能力适配表')}
          subtitle={t('各提供商的 LLM 请求、Token 续期、余额查询、签到等能力支持情况')}
          chevron
          onClick={() => store.openSheet({ kind: 'provider-docs' })}
        />
        <ListItem
          icon='globe'
          title={t('访问官网')}
          subtitle='agent2api.dev'
          chevron
          onClick={() => void openExternalUrl(OFFICIAL_WEBSITE_URL)}
        />
        <ListItem
          icon='spark'
          title={t('开源仓库')}
          subtitle='github.com/aimod-cc/Agent2API'
          chevron
          onClick={() => void openExternalUrl(SOURCE_REPO_URL)}
        />
        <ListItem
          icon='edit'
          title={t('反馈与需求')}
          subtitle={t('问题反馈、功能建议与请求提供商 / 模型支持')}
          chevron
          onClick={() => store.openSheet({ kind: 'about-links', section: 'feedback' })}
        />
        <ListItem
          icon='chat'
          title={t('加入交流群')}
          subtitle={t('QQ 群与 Telegram 群')}
          chevron
          onClick={() => store.openSheet({ kind: 'about-links', section: 'community' })}
        />
      </ListGroup>

      <SectionHeader title='应用更新与数据安全' />
      <CommonCard>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
            <span className='fc-icon-badge'>
              <GlyphIcon name='bolt' size={18} />
            </span>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 14.5, fontWeight: 700 }}>
                {updatePhase === 'available'
                  ? `发现新版本 ${updateInfo?.latestVersion || ''}`
                  : updatePhase === 'downloaded'
                    ? '新版本安装包已就绪'
                    : updateInfo?.noAsset && updatePhase === 'idle'
                      ? `发现新版本 ${updateInfo?.latestVersion || ''}（暂无当前平台安装包）`
                      : updatePhase === 'latest'
                        ? '已是最新版本'
                        : `移动端 v${APP_VERSION}`}
              </div>
              <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', marginTop: 2 }}>
                {updatePhase === 'downloading'
                  ? dlProgress && dlProgress.percent >= 0
                    ? `正在下载安装包 (${dlProgress.percent}%)…`
                    : '正在下载 OEM 安装包…'
                  : '检查 OEM 仓库的正式手机版更新'}
              </div>
            </div>
          </div>

          {updatePhase === 'downloading' ? (
            <button
              type='button'
              className='fc-btn is-sm is-pill'
              onClick={async () => {
                await cancelApkDownload()
                setUpdatePhase('available')
                setDlProgress(null)
              }}
            >
              取消
            </button>
          ) : updatePhase === 'downloaded' ? (
            <button
              type='button'
              className='fc-btn is-primary is-sm is-pill'
              onClick={handleInstallApk}
            >
              {platform === 'ios' ? '分享安装' : '安装'}
            </button>
          ) : updatePhase === 'available' ? (
            <button
              type='button'
              className='fc-btn is-primary is-sm is-pill'
              onClick={selfUpdate ? handleDownloadApk : handleOpenExternalUpdate}
            >
              {selfUpdate ? (platform === 'ios' ? '下载并校验 IPA' : '立即更新') : hasDirectIpa ? '下载 IPA' : '打开 OEM 发布页'}
            </button>
          ) : updateInfo?.noAsset && updatePhase === 'idle' ? (
            <button
              type='button'
              className='fc-btn is-primary is-sm is-pill'
              onClick={() => void openExternalUrl(updatePageUrl)}
            >
              打开发布页
            </button>
          ) : (
            <button
              type='button'
              className='fc-btn is-tonal is-sm is-pill'
              disabled={updatePhase === 'checking'}
              onClick={handleCheckAppUpdate}
            >
              {updatePhase === 'checking' ? '检查中…' : '检查更新'}
            </button>
          )}
        </div>

        {updatePhase === 'downloading' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <div
              style={{
                height: 6,
                borderRadius: 999,
                background: 'var(--fc-inset)',
                overflow: 'hidden',
              }}
            >
              <div
                style={{
                  height: '100%',
                  width: `${Math.max(5, dlProgress?.percent ?? 15)}%`,
                  background: 'var(--fc-primary)',
                  transition: 'width 180ms ease',
                }}
              />
            </div>
          </div>
        ) : null}

        {updatePhase === 'available' && platform === 'ios' ? (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>
              {iosNativeUpdate
                ? '未签名 IPA：先由 App 内原生下载并校验 SHA-256，再通过系统分享交给 AltStore / SideStore 或自签名工具安装。'
                : '未签名 IPA；系统浏览器下载不经过 App 内 SHA-256 校验，请核对 OEM Release 的 SHA256SUMS 后通过 AltStore / SideStore 或自签名安装'}
            </span>
            {hasDirectIpa ? (
              <button
                type='button'
                className='fc-btn is-tonal is-sm is-pill'
                onClick={() => void openExternalUrl(updatePageUrl)}
              >
                打开发布页
              </button>
            ) : null}
          </div>
        ) : null}

        {updateInfo?.checkedAt ? (
          <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>最近检查：{new Date(updateInfo.checkedAt).toLocaleString()}</div>
        ) : null}

        {updateInfo?.digest && (updatePhase === 'available' || updatePhase === 'downloaded') ? (
          <div style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)', wordBreak: 'break-all' }}>SHA-256：{updateInfo.digest}</div>
        ) : null}

        {updateInfo?.notes && (updatePhase === 'available' || updatePhase === 'downloaded' || (updateInfo?.noAsset && updatePhase === 'idle')) ? (
          <div
            className='fc-inner-block'
            style={{ fontSize: 12, color: 'var(--fc-text-secondary)', whiteSpace: 'pre-wrap' }}
          >
            {updateInfo.notes}
          </div>
        ) : null}

        {updateErr ? (
          <div style={{ fontSize: 12.5, color: 'var(--fc-danger)' }}>{updateErr}</div>
        ) : null}
      </CommonCard>

      <ListGroup>
        <ListItem
          icon='database'
          title={t('账号导入 / 导出')}
          subtitle={t('导出账号（全部 / 按提供商 / 单账号）、导入 JSON 文件或从本机 cc-switch 导入')}
          chevron
          onClick={() => store.openSheet({ kind: 'accounts-transfer' })}
        />
        <ListItem
          icon='database'
          title={t('数据管理')}
          subtitle={t('云同步 · 整库备份 / 恢复 · 数据保留 · 数据存储')}
          chevron
          onClick={() => store.openSheet({ kind: 'data-settings' })}
        />
        <ListItem
          icon='activity'
          title={t('版本信息')}
          subtitle={t('版本、运行环境、数据与日志位置、开关与计数')}
          chevron
          onClick={() => store.openSheet({ kind: 'system-info' })}
        />
        <ListItem
          icon='database'
          title='数据库空间'
          subtitle={
            storage?.database?.bytes
              ? `当前占用 ${formatBytes(storage.database.bytes)}`
              : '点击压缩整理历史数据库碎片'
          }
          trailing={
            <button
              type='button'
              className='fc-btn is-tonal is-sm is-pill'
              disabled={compacting}
              onClick={e => {
                e.stopPropagation()
                void handleCompactDb()
              }}
            >
              {compacting ? '整理中…' : '压缩整理'}
            </button>
          }
        />
        <ListItem
          icon='shield'
          title='修改管理员密码'
          subtitle='更新当前网关管理面板的登录密码'
          chevron
          onClick={() => store.openSheet({ kind: 'password' })}
        />
        <ListItem
          icon='link'
          title='第三方登录 (OAuth)'
          subtitle='配置 Google / GitHub / OIDC 登录白名单与绑定账号'
          chevron
          onClick={() => store.openSheet({ kind: 'oauth' })}
        />
        <ListItem
          icon='logout'
          title={<span style={{ color: 'var(--fc-danger)' }}>退出当前网关登录</span>}
          subtitle='清除本地保存的会话令牌与 API Key'
          onClick={() => void handleLogout()}
        />
      </ListGroup>
    </CommonScaffold>
  )
}
