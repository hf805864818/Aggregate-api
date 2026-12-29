import { useEffect, useMemo, useState } from 'react'
import {
  clearAccountRateLimits,
  deleteAccount,
  fetchAccount,
  fetchCustomProviders,
  fetchUserAgentPresets,
  fetchUsageSnapshot,
  fetchAccountUsage,
  fetchProxyPool,
  promoteAccount,
  refreshAccount,
  setAccountEnabled,
  updateAccountPatch,
  updateCustomProvider,
  type Account,
  type CustomProviderSummary,
  type ProxyPoolItem,
  type UsageRow,
} from '../core/api'
import {
  checkinPlanEntryOf,
  codexResetCreditsBadgeOf,
  codexSwitchUnavailableReason,
  earliestExpiryOf,
  effectiveWindowResetAt,
  exactResetLabel,
  foldTitleText,
  formatResetCountdown,
  formatResetCreditRemaining,
  isExhaustedRow,
  isFullRow,
  pickTopResetSummary,
  shortDateLabel,
  splitUsageRows,
  supportsZcodePlanDetails,
  usageModelQuotas,
  usageWindowsOf,
} from '../core/account-insights'
import { parseDailyBurnSnapshot, type DailyBurnSummary } from '../core/accounts-view'
import { formatDateTime, providerDisplayName } from '../core/format'
import { t } from '../core/i18n'
import { usageDisplayOf } from '../core/usage'
import { store, useStore } from '../core/store'
import { groupsOf, limiterBadgeOf, limiterChanges, type LimiterGroup, type LimiterSnapshot } from '../core/account-limiter'
import { BottomSheet, CommonCard, CommonSwitch, ListGroup, ListItem, SegmentedControl, TonalChip } from '../ui/components'
import { parseMobileQuota, supportsAccountUsage } from '../core/usage-model'
import {
  syncUsageSnapshot,
  useUsageClock,
  useUsageStore,
} from '../core/usage-controller'
import { PickerSheet, PickerTrigger, type PickerOption } from '../ui/pickers'
import { useConfirm } from '../ui/confirm-dialog'
import { GlyphIcon, ProviderAvatar } from '../ui/icons'
import { usageTaskPending } from '../../../ui-shared/usage-query-task'
import { accountTitle, isAccountBalancePaused, isAccountRateLimited } from './AccountsView'
import { MobileAccountCaptchaCard } from './MobileAccountCaptchaCard'
import { MobileAccountCredentials } from './MobileAccountCredentials'
import { CreditDetailSheet, UsageWindowsBoardSheet } from './AccountUsageSheets'
import { CodexResetCreditsSheet, CodexSwitchSheet } from './AccountCodexSheets'
import { CheckinPlansSheet } from './CheckinPlansSheet'
import type { PlanEntry } from '../../../ui-shared/checkin'
import { LimiterSection } from './AccountLimiter'
import { AccountProxySheet, accountProxySummary, proxyErrorText } from './accounts-proxy-form'
import { accountProxySource, readProxyDraft, supportsProxyRotate } from '../core/accounts-proxy'
import { AccountQuotaDetailCard } from './MobileQuotaDetail'
import {
  CODEX_SERVICE_TIER_OPTIONS,
  accountUserAgentEditable,
  buildForwardingPatch,
  codexServiceTierLabel,
  forwardingDraftOf,
  isCodexProvider,
  normalizeCodexServiceTier,
  normalizeUsageScheduleMode,
  readUsageDraft,
  readUsageChanges,
  usageQueryOf,
  type CodexServiceTier,
  type UsageScheduleMode,
} from '../core/accounts-settings'
import { CUSTOM_PROTOCOL_OPTIONS } from '../core/preset-providers'
import {
  formatExtraBodyDraft,
  headersRecordToRows,
  MAX_CUSTOM_HEADERS,
  MAX_HEADER_NAME_CHARS,
  MAX_HEADER_VALUE_CHARS,
  normalizeExtraBodyMode,
  parseExtraBodyDraft,
  parseHeaderRows,
  type CustomHeaderRow,
  type ExtraBodyMode,
} from '../../../ui-shared/custom-provider-payload'

type UsageIntervalUnit = 'seconds' | 'minutes' | 'hours'

const USAGE_UNIT_SECONDS: Record<UsageIntervalUnit, number> = {
  seconds: 1,
  minutes: 60,
  hours: 3600,
}

function splitUsageInterval(seconds: number): { value: string; unit: UsageIntervalUnit } {
  if (seconds > 0 && seconds % 3600 === 0) return { value: String(seconds / 3600), unit: 'hours' }
  if (seconds > 0 && seconds % 60 === 0) return { value: String(seconds / 60), unit: 'minutes' }
  if (seconds > 0) return { value: String(seconds), unit: 'seconds' }
  return { value: '10', unit: 'minutes' }
}

const ACCOUNT_CONCURRENCY_MAX = 999
const ACCOUNT_RPM_MAX = 100_000
const ACCOUNT_RPM_WAIT_DEFAULT = 60
const ACCOUNT_RPM_WAIT_MAX = 300

export function AccountDetailSheet({
  account: initialAccount,
  initialQuotaTab,
  onClose,
}: {
  account: Account
  initialQuotaTab?: 'windows' | 'models'
  onClose: () => void
}) {
  const { session } = useStore()
  const usageState = useUsageStore()
  const [account, setAccount] = useState<Account>(initialAccount)
  const { confirm, dialog: confirmDialog } = useConfirm()
  const [nameInput, setNameInput] = useState(() => accountTitle(initialAccount))
  const [concInput, setConcInput] = useState(() => String(Number(initialAccount.maxConcurrent) || 0))
  const [rpmInput, setRpmInput] = useState(() => String(Number(initialAccount.maxRpm) || 0))
  const [rpmWaitInput, setRpmWaitInput] = useState(() =>
    String(typeof initialAccount.rpmWaitSeconds === 'number' ? initialAccount.rpmWaitSeconds : ACCOUNT_RPM_WAIT_DEFAULT),
  )
  const initialUsageQuery = usageQueryOf(initialAccount)
  const initialInterval = splitUsageInterval(initialUsageQuery.enabled ? initialUsageQuery.interval : 0)
  const [usageAutoEnabled, setUsageAutoEnabled] = useState(() => initialUsageQuery.enabled)
  const [usageIntervalInput, setUsageIntervalInput] = useState(() => initialInterval.value)
  const [usageIntervalUnit, setUsageIntervalUnit] = useState<UsageIntervalUnit>(() => initialInterval.unit)
  const [usageScheduleMode, setUsageScheduleMode] = useState<UsageScheduleMode>(
    () => normalizeUsageScheduleMode(initialUsageQuery.scheduleMode),
  )
  const [proxies, setProxies] = useState<ProxyPoolItem[]>([])
  const [busyAction, setBusyAction] = useState('')
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [proxyPickerOpen, setProxyPickerOpen] = useState(false)
  const [customProvider, setCustomProvider] = useState<CustomProviderSummary | null>(null)
  const [providerHeaders, setProviderHeaders] = useState<CustomHeaderRow[]>([])
  const [providerExtraBodyText, setProviderExtraBodyText] = useState('')
  const [providerExtraBodyMode, setProviderExtraBodyMode] = useState<ExtraBodyMode>('default')
  const [providerPayloadOpen, setProviderPayloadOpen] = useState(false)
  const initialForwarding = forwardingDraftOf(initialAccount)
  const [allowRouteSkip, setAllowRouteSkip] = useState(initialForwarding.allowRouteSkip)
  const [codexTier, setCodexTier] = useState<CodexServiceTier>(() =>
    normalizeCodexServiceTier(initialAccount.codexServiceTier),
  )
  const [codexPickerOpen, setCodexPickerOpen] = useState(false)
  const [userAgentInput, setUserAgentInput] = useState(initialForwarding.userAgent)
  const [uaPresets, setUaPresets] = useState<Array<{ id: string; name: string; ua: string }>>([])
  const [uaPickerOpen, setUaPickerOpen] = useState(false)
  const [usageRetriesInput, setUsageRetriesInput] = useState(() => String(initialUsageQuery.retries))
  const [usageTimeoutInput, setUsageTimeoutInput] = useState(() => String(initialUsageQuery.timeoutSeconds))
  const [proxySheetOpen, setProxySheetOpen] = useState(false)
  const [providerProtocol, setProviderProtocol] = useState('')
  const [providerBaseUrl, setProviderBaseUrl] = useState('')
  const [providerProtocolPickerOpen, setProviderProtocolPickerOpen] = useState(false)
  const uaEditable = accountUserAgentEditable(account, store.getState().session?.accounts?.providers)
  const codexAccount = isCodexProvider(account.provider)
  const [limiterSnapshot, setLimiterSnapshot] = useState<LimiterSnapshot>({})
  const [limiterDraft, setLimiterDraft] = useState<LimiterGroup[]>(() => groupsOf(initialAccount))
  const [limiterOpen, setLimiterOpen] = useState(false)
  const [limiterConfirm, setLimiterConfirm] = useState<'save' | 'clear' | null>(null)
  const [limiterRefreshing, setLimiterRefreshing] = useState(false)
  const [breakerNow, setBreakerNow] = useState(() => Date.now())
  const [clockNow, setClockNow] = useState(() => Date.now())
  const [dailyBurn, setDailyBurn] = useState<DailyBurnSummary | null>(null)
  const [usage, setUsage] = useState<UsageRow | null>(null)
  const [usageBusy, setUsageBusy] = useState(false)
  const [windowsBoardOpen, setWindowsBoardOpen] = useState(false)
  const [creditDetailOpen, setCreditDetailOpen] = useState(false)
  const [codexSwitchOpen, setCodexSwitchOpen] = useState(false)
  const [codexResetOpen, setCodexResetOpen] = useState(false)
  const [plansEntry, setPlansEntry] = useState<PlanEntry | null>(null)
  const breakerUntil = Number(account.breakerUntil) || 0
  const breakerRemaining = breakerUntil > breakerNow
    ? Math.max(1, Math.ceil((breakerUntil - breakerNow) / 1000))
    : 0

  useEffect(() => {
    if (breakerUntil <= Date.now()) return
    const timer = window.setInterval(() => {
      const now = Date.now()
      setBreakerNow(now)
      if (now >= breakerUntil) window.clearInterval(timer)
    }, 1000)
    return () => window.clearInterval(timer)
  }, [breakerUntil])

  // 窗口重置倒计时 / 预计恢复时刻 / 重置卡剩余时间按分钟粒度刷新。
  useEffect(() => {
    const timer = window.setInterval(() => setClockNow(Date.now()), 15_000)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    fetchAccount(initialAccount.id, controller.signal)
      .then(fresh => {
        setAccount(fresh)
        setLimiterDraft(groupsOf(fresh))
        setNameInput(accountTitle(fresh))
        setConcInput(String(Number(fresh.maxConcurrent) || 0))
        setRpmInput(String(Number(fresh.maxRpm) || 0))
        setRpmWaitInput(
          String(typeof fresh.rpmWaitSeconds === 'number' ? fresh.rpmWaitSeconds : ACCOUNT_RPM_WAIT_DEFAULT),
        )
        const uq = usageQueryOf(fresh)
        const sp = splitUsageInterval(uq.enabled ? uq.interval : 0)
        setUsageAutoEnabled(uq.enabled)
        setUsageIntervalInput(sp.value)
        setUsageIntervalUnit(sp.unit)
        setUsageScheduleMode(normalizeUsageScheduleMode(uq.scheduleMode))
        setUsageRetriesInput(String(uq.retries))
        setUsageTimeoutInput(String(uq.timeoutSeconds))
        const fwd = forwardingDraftOf(fresh)
        setAllowRouteSkip(fwd.allowRouteSkip)
        setCodexTier(normalizeCodexServiceTier(fwd.codexServiceTier))
        setUserAgentInput(fwd.userAgent)
      })
      .catch(() => {})
    fetchUserAgentPresets(controller.signal)
      .then(list => setUaPresets(list))
      .catch(() => {})
    fetchProxyPool(controller.signal)
      .then(pool => setProxies((pool.items || []).filter(p => p.enabled !== false)))
      .catch(() => {})
    fetchUsageSnapshot(controller.signal, [initialAccount.id])
      .then(snapshot => {
        const row = snapshot.results?.find(item => item.id === initialAccount.id) || null
        setUsage(current => current ?? row)
        setDailyBurn(parseDailyBurnSnapshot(snapshot).dailyBurn[initialAccount.id] || null)
        setLimiterSnapshot(snapshot)
      })
      .catch(() => {})
    void syncUsageSnapshot({ signal: controller.signal })
    if (String(initialAccount.provider || '').startsWith('custom-')) {
      fetchCustomProviders(controller.signal)
        .then(res => {
          const hit = (res.providers || []).find(item => item.id === initialAccount.provider) || null
          if (!hit) return
          const rows = headersRecordToRows(hit.headers)
          const bodyText = formatExtraBodyDraft(hit.extraBody)
          setCustomProvider(hit)
          setProviderHeaders(rows)
          setProviderExtraBodyText(bodyText)
          setProviderExtraBodyMode(normalizeExtraBodyMode(hit.extraBodyMode))
          setProviderProtocol(hit.protocol || 'chat_completions')
          setProviderBaseUrl(hit.baseUrl || '')
          if (rows.length > 0 || bodyText.trim()) setProviderPayloadOpen(true)
        })
        .catch(() => {})
    }
    return () => controller.abort()
  }, [initialAccount.id, initialAccount.provider])

  const handleQueryUsage = async () => {
    if (usageBusy) return
    setUsageBusy(true)
    try {
      const res = await fetchAccountUsage(account.id)
      const row = res.results?.[0] || null
      setUsage(row)
      void store.refresh(true)
      if (!row) {
        store.toast(t('未返回可识别的余额数据'), 'info')
        return
      }
      const display = usageDisplayOf(row)
      if (display.status === 'error') {
        store.toast(display.messages[0] || display.summary, 'danger')
      } else if (display.status === 'notice' || display.status === 'empty' || display.status === 'unknown') {
        store.toast(display.messages[0] || display.summary, 'info')
      } else {
        store.toast('已更新余额信息', 'success')
      }
    } catch (err) {
      store.toast(err instanceof Error ? err.message : t('查询余额失败'), 'danger')
    } finally {
      setUsageBusy(false)
    }
  }
  const usageRow = usageState.rows[account.id]
  const usageTask = usageState.tasks[account.id]
  const usageStarting = usageState.startingKeys.includes(`single:${account.id}`)
  const quotaBusy = usageStarting || usageTaskPending(usageTask)
  const accSupportsUsage = supportsAccountUsage(account, session?.accountFeatures)
  const usageHasCountdown = Boolean(
    usageRow && parseMobileQuota(usageRow, usageState.dailyBurn[account.id]).hasLiveCountdown,
  )
  const quotaNow = useUsageClock(
    quotaBusy || usageHasCountdown,
    quotaBusy ? 1_000 : 30_000,
  )

  const runAction = async (key: string, fn: () => Promise<void>) => {
    if (busyAction) return
    setBusyAction(key)
    try {
      await fn()
      const fresh = await fetchAccount(account.id).catch(() => null)
      if (fresh) {
        setAccount(fresh)
        setLimiterDraft(groupsOf(fresh))
        setConcInput(String(Number(fresh.maxConcurrent) || 0))
        setRpmInput(String(Number(fresh.maxRpm) || 0))
        setRpmWaitInput(
          String(typeof fresh.rpmWaitSeconds === 'number' ? fresh.rpmWaitSeconds : ACCOUNT_RPM_WAIT_DEFAULT),
        )
        const uq = usageQueryOf(fresh)
        const sp = splitUsageInterval(uq.enabled ? uq.interval : 0)
        setUsageAutoEnabled(uq.enabled)
        setUsageIntervalInput(sp.value)
        setUsageIntervalUnit(sp.unit)
        setUsageScheduleMode(normalizeUsageScheduleMode(uq.scheduleMode))
        setUsageRetriesInput(String(uq.retries))
        setUsageTimeoutInput(String(uq.timeoutSeconds))
        const fwd = forwardingDraftOf(fresh)
        setAllowRouteSkip(fwd.allowRouteSkip)
        setCodexTier(normalizeCodexServiceTier(fwd.codexServiceTier))
        setUserAgentInput(fwd.userAgent)
      }
      void store.refresh(true)
    } catch (err) {
      if (key === 'refresh') {
        const fresh = await fetchAccount(account.id).catch(() => null)
        if (fresh) setAccount(fresh)
        void store.refresh(true)
      }
      store.toast(err instanceof Error ? err.message : '操作失败', 'danger')
    } finally {
      setBusyAction('')
    }
  }

  const limiterPatch = limiterChanges(account, limiterDraft)
  const limiterBadge = limiterBadgeOf(account, limiterSnapshot)

  const saveLimiterRules = () => {
    const patch = limiterChanges(account, limiterDraft)
    setLimiterConfirm(null)
    if (!patch) return
    void runAction('limiter-save', async () => {
      await updateAccountPatch(account.id, patch)
      store.toast(t('已更新限制规则'), 'success')
      const snap = await fetchUsageSnapshot(undefined, [account.id]).catch(() => null)
      if (snap) setLimiterSnapshot(snap)
    })
  }

  const clearLimiterRules = () => {
    setLimiterConfirm(null)
    void runAction('limiter-clear', async () => {
      await updateAccountPatch(account.id, { limiterGroups: [] })
      store.toast(t('已清空限制规则'), 'success')
      const snap = await fetchUsageSnapshot(undefined, [account.id]).catch(() => null)
      if (snap) setLimiterSnapshot(snap)
    })
  }

  const refreshLimiterReadings = async () => {
    if (limiterRefreshing) return
    setLimiterRefreshing(true)
    try {
      const res = await fetchAccountUsage(account.id)
      const row = res.results?.[0] || null
      if (row) setUsage(row)
      const snap = await fetchUsageSnapshot(undefined, [account.id])
      setLimiterSnapshot(snap)
    } catch (err) {
      store.toast(err instanceof Error ? err.message : t('查询余额失败'), 'danger')
    } finally {
      setLimiterRefreshing(false)
    }
  }

  const limited = isAccountRateLimited(account)
  const balancePaused = isAccountBalancePaused(account)
  const enabled = account.enabled !== false
  const proxySource = account.proxy?.config?.source || account.proxy?.source
  const currentProxyId =
    !account.proxy || proxySource === 'system'
      ? 'system'
      : proxySource === 'direct'
        ? 'direct'
        : proxySource === 'pool'
          ? (account.proxy.config?.proxyId || account.proxy.id || 'custom')
          : 'custom'
  const usageDisplay = usage ? usageDisplayOf(usage) : null
  const sharedAccountCount = Math.max(
    1,
    (store.getState().session?.accounts?.accounts || []).filter(item => item.provider === account.provider).length,
  )
  const usageColor = usageDisplay?.tone === 'danger'
    ? 'var(--fc-danger)'
    : usageDisplay?.tone === 'warning'
      ? 'var(--fc-warning)'
      : usageDisplay?.tone === 'muted'
        ? 'var(--fc-text-secondary)'
        : 'var(--fc-primary)'
  const usageEntry = useMemo<Record<string, unknown> | null>(() => {
    if (!usage) return null
    const nested = usage.usage
    if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
      return nested as Record<string, unknown>
    }
    return usage as unknown as Record<string, unknown>
  }, [usage])
  const windows = useMemo(() => usageWindowsOf(usageEntry, clockNow), [usageEntry, clockNow])
  const models = useMemo(() => usageModelQuotas(usageEntry), [usageEntry])
  const windowSplit = useMemo(() => splitUsageRows(windows), [windows])
  const topReset = useMemo(
    () => pickTopResetSummary(windows, models, clockNow),
    [windows, models, clockNow],
  )
  const primaryWindows = windowSplit.primary.filter(row => !windowSplit.hiddenIds.has(row.id))
  const hiddenPrimaryCount = windowSplit.hiddenPrimary.length
  const codexResetBadge = useMemo(() => codexResetCreditsBadgeOf(usageEntry), [usageEntry])
  const codexBadgeRemaining = formatResetCreditRemaining(codexResetBadge.soonestExpiresAt, clockNow)
  const isCodexAccount = account.provider === 'codex-subscription'
  const codexSwitchBlocked = codexSwitchUnavailableReason(account)
  const showZcodePlans = supportsZcodePlanDetails(account)

  return (
    <BottomSheet open title='账号详情' onClose={onClose}>
      <CommonCard>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <ProviderAvatar provider={account.provider} size={46} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div
              style={{
                fontSize: 16,
                fontWeight: 700,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {accountTitle(account)}
            </div>
            <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)', marginTop: 2 }}>
              {providerDisplayName(account.provider)}
              {account.email ? ` · ${account.email}` : ''}
            </div>
          </div>
          <CommonSwitch
            checked={enabled}
            disabled={Boolean(busyAction)}
            onChange={next =>
              void runAction('toggle', async () => {
                await setAccountEnabled(account.id, next)
                store.toast(next ? '已启用账号' : '已停用账号', 'success')
              })
            }
          />
        </div>

        {account.needsRelogin ? (
          <div
            className='fc-inner-block'
            style={{ color: 'var(--fc-danger)', fontSize: 12.5, fontWeight: 600 }}
          >
            需重新登录：{account.needsReloginReason || '凭证已失效'}
          </div>
        ) : null}

        {breakerRemaining > 0 ? (
          <div
            className='fc-inner-block'
            style={{ color: 'var(--fc-warning)', fontSize: 12.5, fontWeight: 600 }}
          >
            <div>{t('熔断中 · 剩余 {seconds} 秒', { seconds: breakerRemaining })}</div>
            <div style={{ fontSize: 11.5, fontWeight: 400, marginTop: 4, color: 'var(--fc-text-secondary)' }}>
              {Number(account.breakerFailures) > 0
                ? t('连续失败 {count} 次触发熔断，路由正在跳过该账号。到期后自动试探恢复，模型测试通过也会立即解除。', { count: Number(account.breakerFailures) })
                : t('连续失败触发熔断，路由正在跳过该账号。到期后自动试探恢复，模型测试通过也会立即解除。')}
            </div>
          </div>
        ) : null}

        {limited ? (
          <div
            className='fc-inner-block'
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
            }}
          >
            <span style={{ fontSize: 12.5, color: 'var(--fc-warning)', fontWeight: 600 }}>
              {balancePaused ? '上游已报余额不足，已暂停派单（余额回升后自动恢复）' : '当前账号存在限流或路由冷却记录'}
            </span>
            <button
              type='button'
              className='fc-btn is-sm is-pill'
              style={{ background: 'var(--fc-warning-soft)', color: 'var(--fc-warning)' }}
              disabled={Boolean(busyAction)}
              onClick={() =>
                void runAction('clear-limit', async () => {
                  await clearAccountRateLimits(account.id)
                  store.toast('已清除限流冷却', 'success')
                })
              }
            >
              清除冷却
            </button>
          </div>
        ) : null}

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 8 }}>
          <button
            type='button'
            className='fc-btn is-tonal is-sm'
            style={{ height: 38 }}
            disabled={Boolean(busyAction)}
            onClick={() =>
              void runAction('promote', async () => {
                await promoteAccount(account.id)
                store.toast('已设为首选账号', 'success')
              })
            }
          >
            设为首选
          </button>
          <button
            type='button'
            className='fc-btn is-sm'
            style={{ height: 38 }}
            disabled={Boolean(busyAction)}
            onClick={() =>
              void runAction('refresh', async () => {
                await refreshAccount(account.id)
                store.toast('令牌刷新完成', 'success')
              })
            }
          >
            刷新令牌
          </button>
        </div>
      </CommonCard>

      {usageDisplay ? (
        <CommonCard>
          <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 10 }}>
            <div style={{ fontSize: 13.5, fontWeight: 700 }}>额度与余额</div>
            {usageDisplay.freshness ? (
              <span style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>{usageDisplay.freshness}</span>
            ) : null}
          </div>
          <div className='fc-inner-block' style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
            <div style={{ fontSize: 14, fontWeight: 700, color: usageColor }}>
              {usageDisplay.summary}
            </div>
            {usageDisplay.rows.map((item, idx) => (
              <div
                key={`${item.label}-${idx}`}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  gap: 14,
                  fontSize: 12.5,
                  color: 'var(--fc-text-secondary)',
                }}
              >
                <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>{item.label}</span>
                <span className='fc-mono' style={{ textAlign: 'right' }}>{item.value}</span>
              </div>
            ))}
            {usageDisplay.messages.map((message, idx) => (
              <div
                key={`${message}-${idx}`}
                style={{
                  fontSize: 11.5,
                  lineHeight: 1.45,
                  color: usageDisplay.tone === 'warning' || usageDisplay.tone === 'danger'
                    ? usageColor
                    : 'var(--fc-text-tertiary)',
                }}
              >
                {message}
              </div>
            ))}
          </div>

          {windows.length > 0 ? (
            <div className='fc-inner-block' style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {topReset ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--fc-primary)' }}>
                    {t('最快恢复：{time}', { time: formatResetCountdown(topReset.resetsAt, clockNow).verbose })}
                  </span>
                  <span style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
                    {t('预计 {time}', { time: exactResetLabel(topReset.resetsAt, clockNow) })}
                  </span>
                  {topReset.multiple ? (
                    <span style={{ fontSize: 11.5, color: 'var(--fc-warning)' }}>
                      {t('多个窗口恢复时间不同，以最晚解除限制的窗口为准')}
                    </span>
                  ) : null}
                </div>
              ) : null}

              {primaryWindows.map(row => {
                const value = row.percentText || row.view
                const resetAt = effectiveWindowResetAt(row)
                const reset = resetAt !== null ? formatResetCountdown(resetAt, clockNow) : null
                const valueColor = row.tone === 'warn'
                  ? 'var(--fc-warning)'
                  : row.tone === 'muted'
                    ? 'var(--fc-text-tertiary)'
                    : 'var(--fc-text)'
                return (
                  <div key={row.id} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8 }}>
                      <span style={{ fontSize: 12.5, fontWeight: 600, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {row.window}
                        {row.label && row.label !== row.window ? ` · ${row.label}` : ''}
                      </span>
                      <span className='fc-mono' style={{ display: 'flex', gap: 5, alignItems: 'baseline', flex: 'none', fontSize: 12.5 }}>
                        <span style={{ fontWeight: 700, color: valueColor }}>{value}</span>
                        {reset ? (
                          <span
                            style={{
                              fontSize: 11.5,
                              color: reset.overdue
                                ? 'var(--fc-text-tertiary)'
                                : row.tone === 'warn'
                                  ? 'var(--fc-warning)'
                                  : 'var(--fc-text-tertiary)',
                            }}
                          >
                            · {reset.inline}
                          </span>
                        ) : row.constrainedByModel && row.modelResetsAt !== null ? (
                          <span style={{ fontSize: 11.5, color: 'var(--fc-warning)' }}>· {t('受模型配额限制')}</span>
                        ) : null}
                      </span>
                    </div>
                    {row.percent !== null && !row.unlimited ? (
                      <div style={{ height: 4, borderRadius: 999, background: 'var(--fc-inset)', overflow: 'hidden' }}>
                        <div
                          style={{
                            width: `${Math.max(0, Math.min(100, row.percent))}%`,
                            height: '100%',
                            background: row.tone === 'warn'
                              ? 'var(--fc-warning)'
                              : row.tone === 'muted'
                                ? 'var(--fc-text-tertiary)'
                                : 'var(--fc-primary)',
                            opacity: row.tone === 'muted' ? 0.45 : 0.85,
                          }}
                        />
                      </div>
                    ) : null}
                    {isFullRow(row) && !row.unlimited ? (
                      <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
                        {t('当前满额，无需等待恢复')}
                      </div>
                    ) : null}
                    {!row.unlimited && isExhaustedRow(row) && row.expiresAt !== null ? (
                      <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
                        {t('到期 {date}', { date: formatDateTime(row.expiresAt) })}
                      </div>
                    ) : null}
                    {row.aside ? (
                      <div style={{ fontSize: 11, color: 'var(--fc-text-tertiary)' }}>{t('仅供展示，不参与路由')}</div>
                    ) : null}
                  </div>
                )
              })}

              {windowSplit.inlineSupplement.map(row => (
                <div
                  key={row.id}
                  style={{ display: 'flex', justifyContent: 'space-between', gap: 10, fontSize: 12, color: 'var(--fc-text-secondary)' }}
                >
                  <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {row.aside ? row.label : row.window}
                  </span>
                  <span className='fc-mono'>{row.percentText || row.view}</span>
                </div>
              ))}

              {windowSplit.folds.map((fold, idx) => {
                const hint = earliestExpiryOf(fold, windowSplit, clockNow)
                return (
                  <button
                    key={`${fold.name}-${idx}`}
                    type='button'
                    className='fc-btn is-sm'
                    style={{ justifyContent: 'space-between', width: '100%', height: 'auto', padding: '7px 10px' }}
                    onClick={() => setWindowsBoardOpen(true)}
                  >
                    <span style={{ fontSize: 12, fontWeight: 600 }}>{foldTitleText(fold)}</span>
                    {hint ? (
                      <span style={{ fontSize: 11.5, color: hint.soon ? 'var(--fc-warning)' : 'var(--fc-text-tertiary)' }}>
                        {t('最早 {date} 到期', { date: shortDateLabel(hint.at, clockNow) })}
                      </span>
                    ) : null}
                  </button>
                )
              })}

              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <button
                  type='button'
                  className='fc-btn is-sm is-tonal'
                  onClick={() => setWindowsBoardOpen(true)}
                >
                  {t('查看全部窗口')}
                </button>
                {hiddenPrimaryCount > 0 ? (
                  <span style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
                    {t('另有 {n} 个窗口已折叠，点「查看全部窗口」展开', { n: hiddenPrimaryCount })}
                  </span>
                ) : null}
              </div>
            </div>
          ) : null}

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              type='button'
              className='fc-btn is-sm is-tonal'
              onClick={() => setCreditDetailOpen(true)}
            >
              <GlyphIcon name='dollar' size={14} />
              <span>{t('余额详情 / 积分明细')}</span>
            </button>
          </div>
        </CommonCard>
      ) : null}

      {isCodexAccount ? (
        <CommonCard>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 13.5, fontWeight: 700 }}>{t('Codex 客户端')}</div>
              <div style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)', marginTop: 2, lineHeight: 1.45 }}>
                {t('将该账号的官方登录态写入网关所在机器的 Codex 配置目录，支持备份回滚。')}
              </div>
            </div>
          </div>
          {codexResetBadge.count > 0 || codexBadgeRemaining ? (
            <button
              type='button'
              className={`fc-btn is-sm ${codexBadgeRemaining?.urgent && !codexBadgeRemaining.expired ? 'is-primary' : 'is-tonal'}`}
              style={{ justifyContent: 'flex-start', width: '100%' }}
              onClick={() => setCodexResetOpen(true)}
            >
              <GlyphIcon name='gift' size={14} />
              <span>
                {t('重置卡 ×{n}', { n: codexResetBadge.count })}
                {codexBadgeRemaining && !codexBadgeRemaining.expired ? ` · ${codexBadgeRemaining.text}` : ''}
              </span>
            </button>
          ) : null}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            <button
              type='button'
              className='fc-btn is-sm is-tonal'
              disabled={Boolean(codexSwitchBlocked)}
              title={codexSwitchBlocked || t('将该 Codex 账号的官方登录态切换到网关所在机器的客户端')}
              onClick={() => setCodexSwitchOpen(true)}
            >
              {t('切号')}
            </button>
            <button
              type='button'
              className='fc-btn is-sm'
              onClick={() => setCodexResetOpen(true)}
            >
              {t('重置卡明细')}
            </button>
          </div>
          {codexSwitchBlocked ? (
            <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>{codexSwitchBlocked}</div>
          ) : null}
        </CommonCard>
      ) : null}

      {showZcodePlans ? (
        <CommonCard>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 13.5, fontWeight: 700 }}>{t('ZCode 套餐')}</div>
              <div style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)', marginTop: 2, lineHeight: 1.45 }}>
                {t('查看本期活动、可领套餐与账号名下套餐，可配合人机验证领取。')}
              </div>
            </div>
            <button
              type='button'
              className='fc-btn is-sm is-tonal'
              style={{ flex: 'none' }}
              onClick={() => setPlansEntry(checkinPlanEntryOf(account, accountTitle(account)))}
            >
              {t('套餐明细')}
            </button>
          </div>
        </CommonCard>
      ) : null}
      <AccountQuotaDetailCard
        account={account}
        row={usageRow}
        task={usageTask}
        allTasks={usageState.tasks}
        starting={usageStarting}
        dailyBurn={usageState.dailyBurn[account.id]}
        supportsUsage={accSupportsUsage}
        initialTab={initialQuotaTab}
        now={quotaNow}
      />

      <CommonCard>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
          <div style={{ minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 13.5, fontWeight: 700 }}>{t('限制器')}</span>
              {limiterBadge ? (
                <span title={limiterBadge.title}>
                  <TonalChip tone='warning'>{limiterBadge.label}</TonalChip>
                </span>
              ) : limiterDraft.length > 0 ? (
                <TonalChip>{t('已配置 {n} 个条件组', { n: limiterDraft.length })}</TonalChip>
              ) : null}
            </div>
            {limiterDraft.length === 0 ? (
              <div style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)', marginTop: 2 }}>
                {t('还没有条件组：账号照常参与转发，不设置额度保护。')}
              </div>
            ) : limiterBadge ? (
              <div style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)', marginTop: 2 }}>
                {t('已配置 {n} 个条件组', { n: limiterDraft.length })}
              </div>
            ) : null}
          </div>
          <button
            type='button'
            className='fc-btn is-sm is-pill'
            onClick={() => setLimiterOpen(open => !open)}
          >
            {limiterOpen ? t('收起') : t('展开')}
          </button>
        </div>

        {limiterOpen ? (
          <>
            <LimiterSection
              account={account}
              provider={account.provider}
              draft={limiterDraft}
              onChange={next => {
                setLimiterDraft(next)
                setLimiterConfirm(null)
              }}
              snapshot={limiterSnapshot}
              allowBalance
              context='account'
              onRefresh={() => void refreshLimiterReadings()}
              refreshing={limiterRefreshing}
            />

            {limiterConfirm === 'save' ? (
              <div className='fc-inner-block' style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ fontSize: 12.5, fontWeight: 600 }}>{t('确定保存限制规则的修改？')}</div>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button
                    type='button'
                    className='fc-btn is-sm'
                    style={{ flex: 1 }}
                    onClick={() => setLimiterConfirm(null)}
                  >
                    {t('取消')}
                  </button>
                  <button
                    type='button'
                    className='fc-btn is-sm is-primary'
                    style={{ flex: 1.4 }}
                    disabled={Boolean(busyAction)}
                    onClick={saveLimiterRules}
                  >
                    {t('确认保存')}
                  </button>
                </div>
              </div>
            ) : null}

            {limiterConfirm === 'clear' ? (
              <div
                className='fc-inner-block'
                style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
              >
                <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--fc-danger)' }}>
                  {t('确定清空该账号的全部限制规则？')}
                </div>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button
                    type='button'
                    className='fc-btn is-sm'
                    style={{ flex: 1 }}
                    onClick={() => setLimiterConfirm(null)}
                  >
                    {t('取消')}
                  </button>
                  <button
                    type='button'
                    className='fc-btn is-sm is-danger'
                    style={{ flex: 1.4 }}
                    disabled={Boolean(busyAction)}
                    onClick={clearLimiterRules}
                  >
                    {t('确认清空')}
                  </button>
                </div>
              </div>
            ) : null}

            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type='button'
                className='fc-btn is-primary'
                style={{ flex: 1.4 }}
                disabled={!limiterPatch || Boolean(busyAction)}
                onClick={() => {
                  if (limiterChanges(account, limiterDraft)) setLimiterConfirm('save')
                }}
              >
                {busyAction === 'limiter-save' ? t('保存中…') : t('保存限制规则')}
              </button>
              <button
                type='button'
                className='fc-btn is-danger'
                style={{ flex: 1 }}
                disabled={limiterDraft.length === 0 || Boolean(busyAction)}
                onClick={() => setLimiterConfirm('clear')}
              >
                {t('清空全部规则')}
              </button>
            </div>
          </>
        ) : null}
      </CommonCard>

      <CommonCard>
        <div style={{ fontSize: 13.5, fontWeight: 700 }}>备注名与网络代理</div>
        <div style={{ display: 'flex', gap: 8 }}>
          <input
            type='text'
            className='fc-input'
            value={nameInput}
            onChange={e => setNameInput(e.target.value)}
            placeholder='输入账号备注名称'
          />
          <button
            type='button'
            className='fc-btn is-primary'
            disabled={!nameInput.trim() || Boolean(busyAction)}
            onClick={() =>
              void runAction('rename', async () => {
                await updateAccountPatch(account.id, { name: nameInput.trim() })
                store.toast('已更新账号名称', 'success')
              })
            }
          >
            保存
          </button>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 4 }}>
          <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)', fontWeight: 600 }}>
            {t('出站网络代理')}
          </span>
          <PickerTrigger
            valueLabel={accountProxySummary(account)}
            disabled={busyAction === 'proxy'}
            onClick={() => setProxySheetOpen(true)}
            ariaLabel={t('出站网络代理')}
          />
          {account.proxy?.error ? (
            <div style={{ fontSize: 11.5, color: 'var(--fc-danger)', lineHeight: 1.45 }}>
              {t('当前代理不可用：{error}（不会自动改为直连）', { error: account.proxy.error })}
            </div>
          ) : null}
          {proxySheetOpen ? (
            <AccountProxySheet
              account={account}
              allowRotate={supportsProxyRotate(
                customProvider,
                account.baseUrl || undefined,
                accountProxySource(account),
              )}
              onClose={() => setProxySheetOpen(false)}
              onSave={async draft => {
                const parsed = readProxyDraft(draft)
                if (!parsed.ok) {
                  store.toast(proxyErrorText(parsed.error), 'danger')
                  return
                }
                await runAction('proxy', async () => {
                  await updateAccountPatch(account.id, { proxy: parsed.value })
                  store.toast(t('已更新账号出站代理'), 'success')
                })
                setProxySheetOpen(false)
              }}
            />
          ) : null}
        </div>
      </CommonCard>

      {(store.getState().session?.accountVerificationProviders ?? []).includes(account.provider || '') ? (
        <MobileAccountCaptchaCard accountId={account.id} />
      ) : null}

      <CommonCard>
        <div>
          <div style={{ fontSize: 13.5, fontWeight: 700 }}>{t('并发与请求速率')}</div>
          <div style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)', marginTop: 2 }}>
            {t('按 60 秒滑动窗口控制单账号请求速率；超速时优先切换其他账号，全满后排队等待')}
          </div>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)', fontWeight: 600 }}>
              {t('并发上限')}
            </span>
            <input
              type='number'
              min={0}
              max={ACCOUNT_CONCURRENCY_MAX}
              step={1}
              className='fc-input'
              value={concInput}
              onChange={e => setConcInput(e.target.value)}
              placeholder='0'
            />
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)', fontWeight: 600 }}>
              {t('请求速率上限（RPM）')}
            </span>
            <input
              type='number'
              min={0}
              max={ACCOUNT_RPM_MAX}
              step={1}
              className='fc-input'
              value={rpmInput}
              onChange={e => setRpmInput(e.target.value)}
              placeholder='0'
            />
          </div>
        </div>
        {Number(rpmInput) > 0 ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)', fontWeight: 600 }}>
              {t('超速最长等待（秒）')}
            </span>
            <input
              type='number'
              min={0}
              max={ACCOUNT_RPM_WAIT_MAX}
              step={1}
              className='fc-input'
              value={rpmWaitInput}
              onChange={e => setRpmWaitInput(e.target.value)}
              placeholder={String(ACCOUNT_RPM_WAIT_DEFAULT)}
            />
            <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.45 }}>
              {t('可用账号均达速率上限时的最长排队时长；填 0 表示不等待，直接返回 429。')}
            </div>
          </div>
        ) : (
          <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
            {t('填 0 表示不限制')}
          </div>
        )}
        <button
          type='button'
          className='fc-btn is-primary'
          disabled={Boolean(busyAction)}
          onClick={() => {
            const conc = Number(concInput.trim() || '0')
            if (!Number.isInteger(conc) || conc < 0 || conc > ACCOUNT_CONCURRENCY_MAX) {
              store.toast(t('并发上限必须是 0~{max} 的整数', { max: ACCOUNT_CONCURRENCY_MAX }), 'danger')
              return
            }
            const rpm = Number(rpmInput.trim() || '0')
            if (!Number.isInteger(rpm) || rpm < 0 || rpm > ACCOUNT_RPM_MAX) {
              store.toast(t('请求速率上限必须是 0~{max} 的整数', { max: ACCOUNT_RPM_MAX }), 'danger')
              return
            }
            const rpmWait = Number(rpmWaitInput.trim() || '0')
            if (!Number.isInteger(rpmWait) || rpmWait < 0 || rpmWait > ACCOUNT_RPM_WAIT_MAX) {
              store.toast(t('超速最长等待必须是 0~{max} 的整数秒', { max: ACCOUNT_RPM_WAIT_MAX }), 'danger')
              return
            }
            void runAction('limits', async () => {
              await updateAccountPatch(account.id, {
                maxConcurrent: conc,
                maxRpm: rpm,
                rpmWaitSeconds: rpmWait,
              })
              store.toast(t('已更新并发与速率限制'), 'success')
            })
          }}
        >
          {busyAction === 'limits' ? t('保存中…') : t('保存速率设置')}
        </button>
      </CommonCard>

      <CommonCard>
        <div>
          <div style={{ fontSize: 13.5, fontWeight: 700 }}>{t('转发行为')}</div>
          <div style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)', marginTop: 2 }}>
            {t('仅作用于当前账号的转发容错与请求标识')}
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 12.5, fontWeight: 600 }}>{t('失败后允许换号')}</div>
            <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.45 }}>
              {t('关闭后，该账号转发失败时返回本次错误，不再顺延其他账号。禁用、无凭证和限制器等保护仍生效。')}
            </div>
          </div>
          <CommonSwitch
            checked={allowRouteSkip}
            disabled={Boolean(busyAction)}
            onChange={setAllowRouteSkip}
          />
        </div>
        {codexAccount ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)', fontWeight: 600 }}>
              {t('Codex 推理速度档位')}
            </span>
            <PickerTrigger
              valueLabel={t(codexServiceTierLabel(codexTier))}
              disabled={Boolean(busyAction)}
              onClick={() => setCodexPickerOpen(true)}
              ariaLabel={t('Codex 推理速度档位')}
            />
            <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.45 }}>
              {t('覆盖该账号的转发速度与切号默认档位（Fast 约 2×、Ultrafast 约 6× 消耗）。')}
            </div>
            <PickerSheet
              open={codexPickerOpen}
              title={t('Codex 推理速度档位')}
              options={CODEX_SERVICE_TIER_OPTIONS.map(option => ({
                value: option.value,
                label: t(option.label),
              }))}
              value={codexTier}
              onSelect={value => {
                setCodexTier(normalizeCodexServiceTier(value))
                setCodexPickerOpen(false)
              }}
              onClose={() => setCodexPickerOpen(false)}
            />
          </div>
        ) : null}
        {uaEditable ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)', fontWeight: 600 }}>
              {t('请求标识')} · User-Agent
            </span>
            <div style={{ display: 'flex', gap: 8 }}>
              <input
                type='text'
                className='fc-input fc-mono'
                value={userAgentInput}
                disabled={Boolean(busyAction)}
                placeholder={t('留空使用提供商默认值')}
                onChange={e => setUserAgentInput(e.target.value)}
              />
              <button
                type='button'
                className='fc-btn is-sm is-pill'
                disabled={!uaPresets.length || Boolean(busyAction)}
                onClick={() => setUaPickerOpen(true)}
              >
                {uaPresets.find(item => item.ua === userAgentInput.trim())?.name || t('预置')}
              </button>
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.45 }}>
              {t('用于当前账号的对话、余额查询、模型拉取、模型测试、签到及凭证刷新等上游请求。留空使用提供商默认值；可选预置或直接填写。')}
            </div>
            <PickerSheet
              open={uaPickerOpen}
              title={t('选择预置客户端')}
              searchable
              options={uaPresets.map(item => ({ value: item.ua, label: item.name, subtitle: item.ua }))}
              value={userAgentInput.trim()}
              onSelect={ua => {
                setUserAgentInput(ua)
                setUaPickerOpen(false)
              }}
              onClose={() => setUaPickerOpen(false)}
            />
          </div>
        ) : (
          <div className='fc-inner-block' style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
            {t('该提供商使用固定客户端请求标识，暂不支持自定义 User-Agent。')}
          </div>
        )}
        <button
          type='button'
          className='fc-btn is-primary'
          disabled={Boolean(busyAction)}
          onClick={() => {
            const patch = buildForwardingPatch(
              account,
              {
                allowRouteSkip,
                codexServiceTier: codexTier,
                userAgent: userAgentInput,
              },
              { uaEditable },
            )
            if (!Object.keys(patch).length) {
              store.toast(t('转发行为没有改动'), 'info')
              return
            }
            void runAction('forwarding', async () => {
              await updateAccountPatch(account.id, patch)
              store.toast(t('已更新转发行为'), 'success')
            })
          }}
        >
          {busyAction === 'forwarding' ? t('保存中…') : t('保存转发行为')}
        </button>
      </CommonCard>

      <CommonCard>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
          <div>
            <div style={{ fontSize: 13.5, fontWeight: 700 }}>{t('自动余额查询')}</div>
            <div style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)', marginTop: 2 }}>
              {t('配置该账号的自动查询间隔与调度覆盖模式')}
            </div>
          </div>
          <CommonSwitch
            checked={usageAutoEnabled}
            disabled={Boolean(busyAction)}
            onChange={setUsageAutoEnabled}
          />
        </div>

        {usageAutoEnabled ? (
          <>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)', fontWeight: 600 }}>
                {t('查询间隔')}
              </span>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <input
                  type='number'
                  min={1}
                  step={1}
                  className='fc-input'
                  style={{ width: 100, flex: 'none' }}
                  value={usageIntervalInput}
                  onChange={e => setUsageIntervalInput(e.target.value)}
                />
                <div style={{ flex: 1 }}>
                  <SegmentedControl
                    inCard
                    options={[
                      { id: 'seconds' as UsageIntervalUnit, label: t('秒') },
                      { id: 'minutes' as UsageIntervalUnit, label: t('分钟') },
                      { id: 'hours' as UsageIntervalUnit, label: t('小时') },
                    ]}
                    value={usageIntervalUnit}
                    onChange={setUsageIntervalUnit}
                  />
                </div>
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)', fontWeight: 600 }}>
                  {t('调度模式')}
                </span>
                {usageScheduleMode === 'global' ? (
                  <button
                    type='button'
                    onClick={() => store.openSheet({ kind: 'usage-schedule' })}
                    style={{
                      border: 0,
                      background: 'transparent',
                      padding: 0,
                      fontSize: 12,
                      fontWeight: 500,
                      color: 'var(--fc-primary)',
                      cursor: 'pointer',
                    }}
                  >
                    {t('调整全局策略')}
                  </button>
                ) : null}
              </div>
              <SegmentedControl
                inCard
                options={[
                  { id: 'global' as UsageScheduleMode, label: t('遵循全局策略') },
                  { id: 'fixed' as UsageScheduleMode, label: t('严格固定间隔') },
                ]}
                value={usageScheduleMode}
                onChange={setUsageScheduleMode}
              />
              <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.45 }}>
                {usageScheduleMode === 'fixed'
                  ? t('跳过全局调用补查、空闲/禁用降频与同出口错峰，严格按上方间隔刷新。')
                  : t('跟随全局余额查询调度策略（调用后补查、空闲/禁用降频、同出口错峰）。')}
              </div>
            </div>
          </>
        ) : null}

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)', fontWeight: 600 }}>
              {t('整轮查询时限（秒）')}
            </span>
            <input
              type='number'
              min={15}
              max={180}
              step={1}
              className='fc-input'
              value={usageTimeoutInput}
              onChange={e => setUsageTimeoutInput(e.target.value)}
            />
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)', fontWeight: 600 }}>
              {t('失败重试次数')}
            </span>
            <input
              type='number'
              min={0}
              max={10}
              step={1}
              className='fc-input'
              value={usageRetriesInput}
              onChange={e => setUsageRetriesInput(e.target.value)}
            />
          </div>
        </div>
        <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.45 }}>
          {t('整轮查询时限默认 60 秒，包含重试等待；失败重试只重试临时故障，凭证错误不重试。')}
        </div>

        <button
          type='button'
          className='fc-btn is-primary'
          disabled={Boolean(busyAction)}
          onClick={() => {
            const draft = {
              enabled: usageAutoEnabled,
              intervalInput: usageIntervalInput,
              unit: usageIntervalUnit,
              retriesInput: usageRetriesInput,
              timeoutInput: usageTimeoutInput,
              scheduleMode: usageScheduleMode,
            }
            const parsed = readUsageDraft(draft)
            if (parsed.error) {
              store.toast(t(parsed.error, { max: 10, min: 30 }), 'danger')
              return
            }
            const changes = readUsageChanges(account, draft)
            if (!changes) {
              store.toast(t('查询设置没有改动'), 'info')
              return
            }
            if ('error' in changes) {
              store.toast(t(changes.error, { max: 10, min: 30 }), 'danger')
              return
            }
            void runAction('usageQuery', async () => {
              await updateAccountPatch(account.id, changes.patch)
              store.toast(t('已更新自动查询设置'), 'success')
            })
          }}
        >
          {busyAction === 'usageQuery' ? t('保存中…') : t('保存查询设置')}
        </button>
      </CommonCard>

      {customProvider?.id ? (
        <CommonCard>
          <div>
            <div style={{ fontSize: 13.5, fontWeight: 700 }}>{t('连接设置（提供商共享）')}</div>
            <div style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)', marginTop: 2 }}>
              {t('「{name}」名下 {count} 个账号共用这些连接设置。修改协议或 Base URL 可能中断正在进行的请求。', {
                name: customProvider.name || customProvider.id,
                count: sharedAccountCount,
              })}
            </div>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)', fontWeight: 600 }}>
              {t('默认协议')}
            </span>
            <PickerTrigger
              valueLabel={
                CUSTOM_PROTOCOL_OPTIONS.find(item => item.value === providerProtocol)?.label
                || providerProtocol
                || 'OpenAI - Chat Completions'
              }
              disabled={Boolean(busyAction)}
              onClick={() => setProviderProtocolPickerOpen(true)}
              ariaLabel={t('默认协议')}
            />
            <PickerSheet
              open={providerProtocolPickerOpen}
              title={t('默认协议')}
              options={CUSTOM_PROTOCOL_OPTIONS.map(item => ({ value: item.value, label: item.label }))}
              value={providerProtocol || 'chat_completions'}
              onSelect={value => {
                setProviderProtocol(value)
                setProviderProtocolPickerOpen(false)
              }}
              onClose={() => setProviderProtocolPickerOpen(false)}
            />
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)', fontWeight: 600 }}>Base URL</span>
            <input
              type='url'
              className='fc-input fc-mono'
              value={providerBaseUrl}
              disabled={Boolean(busyAction)}
              onChange={e => setProviderBaseUrl(e.target.value)}
              placeholder='https://api.example.com/v1'
            />
          </div>
          <button
            type='button'
            className='fc-btn is-tonal'
            disabled={Boolean(busyAction)}
            onClick={() => {
              void (async () => {
              const nextBase = providerBaseUrl.trim()
              const nextProtocol = providerProtocol || 'chat_completions'
              if (!nextBase) {
                store.toast(t('请填写 Base URL'), 'danger')
                return
              }
              if (
                nextBase === (customProvider.baseUrl || '')
                && nextProtocol === (customProvider.protocol || 'chat_completions')
              ) {
                store.toast(t('连接设置没有改动'), 'info')
                return
              }
              const confirmed = await confirm({
                title: t('保存提供商共用配置？'),
                message: t('「{name}」名下 {count} 个账号共用这些连接设置。修改协议或 Base URL 可能中断正在进行的请求。', {
                  name: customProvider.name || customProvider.id || '',
                  count: sharedAccountCount,
                }),
                confirmLabel: t('保存连接设置'),
                danger: true,
              })
              if (!confirmed) return
              const providerId = customProvider.id || ''
              void runAction('providerConnection', async () => {
                const saved = await updateCustomProvider({
                  id: providerId,
                  protocol: nextProtocol,
                  baseUrl: nextBase,
                })
                if (saved.provider) {
                  setCustomProvider(saved.provider)
                  setProviderProtocol(saved.provider.protocol || nextProtocol)
                  setProviderBaseUrl(saved.provider.baseUrl || nextBase)
                }
                store.toast(t('已保存提供商连接设置'), 'success')
              })
              })()
            }}
          >
            {busyAction === 'providerConnection' ? t('保存中…') : t('保存连接设置')}
          </button>

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
            <div>
              <div style={{ fontSize: 13.5, fontWeight: 700 }}>{t('自定义请求头与请求体')}</div>
              <div style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)', marginTop: 2 }}>
                {t('作用于「{name}」名下全部账号', { name: customProvider.name || customProvider.id })}
              </div>
            </div>
            <button
              type='button'
              className='fc-btn is-sm is-tonal'
              onClick={() => setProviderPayloadOpen(open => !open)}
            >
              {providerPayloadOpen ? t('收起') : t('展开')}
            </button>
          </div>

          {providerPayloadOpen ? (
            <>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)', fontWeight: 600 }}>
                    {t('自定义请求头')}
                  </span>
                  <button
                    type='button'
                    className='fc-btn is-sm'
                    disabled={Boolean(busyAction) || providerHeaders.length >= MAX_CUSTOM_HEADERS}
                    onClick={() => setProviderHeaders(rows => [...rows, { key: '', value: '' }])}
                  >
                    {t('+ 添加请求头')}
                  </button>
                </div>
                {providerHeaders.length === 0 ? (
                  <div className='fc-inner-block' style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
                    {t('未配置；需要时可添加静态 HTTP 请求头，最多 {max} 条。', { max: MAX_CUSTOM_HEADERS })}
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {providerHeaders.map((row, idx) => (
                      <div key={idx} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                        <input
                          type='text'
                          className='fc-input fc-mono'
                          style={{ flex: 1, minWidth: 0 }}
                          maxLength={MAX_HEADER_NAME_CHARS}
                          placeholder={t('Header 名称，如 X-Tenant-Id')}
                          value={row.key}
                          onChange={e =>
                            setProviderHeaders(list =>
                              list.map((item, i) => (i === idx ? { ...item, key: e.target.value } : item)),
                            )
                          }
                        />
                        <input
                          type='text'
                          className='fc-input fc-mono'
                          style={{ flex: 1.2, minWidth: 0 }}
                          maxLength={MAX_HEADER_VALUE_CHARS}
                          placeholder={t('Header 值')}
                          value={row.value}
                          onChange={e =>
                            setProviderHeaders(list =>
                              list.map((item, i) => (i === idx ? { ...item, value: e.target.value } : item)),
                            )
                          }
                        />
                        <button
                          type='button'
                          className='fc-btn is-sm'
                          aria-label={t('移除请求头')}
                          onClick={() => setProviderHeaders(list => list.filter((_, i) => i !== idx))}
                        >
                          ×
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)', fontWeight: 600 }}>
                  {t('自定义请求体（JSON）')}
                </span>
                <SegmentedControl
                  inCard
                  options={[
                    { id: 'default' as ExtraBodyMode, label: t('缺省补充') },
                    { id: 'override' as ExtraBodyMode, label: t('强制覆盖') },
                  ]}
                  value={providerExtraBodyMode}
                  onChange={setProviderExtraBodyMode}
                />
                <textarea
                  className='fc-input fc-mono'
                  rows={4}
                  spellCheck={false}
                  style={{ height: 'auto', minHeight: 84, padding: '8px 10px', lineHeight: 1.45, resize: 'vertical' }}
                  placeholder={'{\n  "safety_identifier": "usr_9f81c2a0"\n}'}
                  value={providerExtraBodyText}
                  onChange={e => setProviderExtraBodyText(e.target.value)}
                />
                <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.45 }}>
                  {providerExtraBodyMode === 'override'
                    ? t('合并到发往上游的请求体顶层并强制覆盖同名字段；不支持修改 model、stream 或内部字段。')
                    : t('仅在客户端未传入对应顶层字段（或为 null）时注入，保留客户端显式参数；不支持修改 model、stream 或内部字段。')}
                </div>
              </div>

              <button
                type='button'
                className='fc-btn is-primary'
                disabled={Boolean(busyAction)}
                onClick={() => {
                  const headersResult = parseHeaderRows(providerHeaders, t)
                  if ('error' in headersResult) {
                    store.toast(headersResult.error, 'danger')
                    return
                  }
                  const bodyResult = parseExtraBodyDraft(providerExtraBodyText, t)
                  if ('error' in bodyResult) {
                    store.toast(bodyResult.error, 'danger')
                    return
                  }
                  const providerId = customProvider.id || ''
                  void runAction('providerPayload', async () => {
                    const saved = await updateCustomProvider({
                      id: providerId,
                      headers: headersResult.headers,
                      extraBody: bodyResult.extraBody,
                      extraBodyMode: providerExtraBodyMode,
                    })
                    if (saved.provider) {
                      setCustomProvider(saved.provider)
                      setProviderHeaders(headersRecordToRows(saved.provider.headers))
                      setProviderExtraBodyText(formatExtraBodyDraft(saved.provider.extraBody))
                      setProviderExtraBodyMode(normalizeExtraBodyMode(saved.provider.extraBodyMode))
                    }
                    store.toast(t('已保存自定义请求配置'), 'success')
                  })
                }}
              >
                {busyAction === 'providerPayload' ? t('保存中…') : t('保存请求配置')}
              </button>
            </>
          ) : null}
        </CommonCard>
      ) : null}

      <MobileAccountCredentials
        account={account}
        onAccountUpdated={next => setAccount(next)}
      />

      <ListGroup>
        <ListItem
          icon='key'
          title='访问令牌到期'
          trailing={
            <span className='fc-mono' style={{ fontSize: 12 }}>
              {formatDateTime(
                account.accessTokenExpiresAt || account.tokenExpiresAt || account.expiresAt,
              )}
            </span>
          }
        />
        <ListItem
          icon='history'
          title='刷新令牌到期'
          trailing={
            <span
              className='fc-mono'
              style={{ fontSize: 12, color: account.needsRelogin ? 'var(--fc-danger)' : undefined }}
            >
              {account.needsRelogin
                ? t('已失效')
                : account.refreshTokenLongLived
                  ? t('长期有效')
                  : formatDateTime(account.refreshTokenExpiresAt || account.refreshExpiresAt)}
            </span>
          }
        />
      </ListGroup>

      {!confirmDelete ? (
        <button
          type='button'
          className='fc-btn is-danger'
          style={{ width: '100%' }}
          onClick={() => setConfirmDelete(true)}
        >
          <GlyphIcon name='trash' size={16} />
          <span>删除该账号</span>
        </button>
      ) : (
        <CommonCard>
          <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--fc-danger)' }}>
            确定要永久删除「{accountTitle(account)}」吗？
          </div>
          <div style={{ display: 'flex', gap: 10 }}>
            <button
              type='button'
              className='fc-btn'
              style={{ flex: 1 }}
              onClick={() => setConfirmDelete(false)}
            >
              取消
            </button>
            <button
              type='button'
              className='fc-btn is-danger'
              style={{ flex: 1 }}
              disabled={Boolean(busyAction)}
              onClick={() =>
                void runAction('delete', async () => {
                  await deleteAccount(account.id)
                  store.toast('账号已删除', 'success')
                  onClose()
                })
              }
            >
              确认删除
            </button>
          </div>
        </CommonCard>
      )}

      <UsageWindowsBoardSheet
        open={windowsBoardOpen}
        title={t('各窗口恢复时间')}
        entry={usageEntry}
        now={clockNow}
        onClose={() => setWindowsBoardOpen(false)}
      />
      <CreditDetailSheet
        open={creditDetailOpen}
        title={t('额度与积分明细 · {name}', { name: accountTitle(account) })}
        row={usage}
        dailyBurn={dailyBurn}
        now={clockNow}
        onClose={() => setCreditDetailOpen(false)}
        onRefresh={handleQueryUsage}
        refreshing={usageBusy}
      />
      {isCodexAccount ? (
        <>
          <CodexSwitchSheet
            open={codexSwitchOpen}
            account={account}
            accountName={accountTitle(account)}
            onClose={() => setCodexSwitchOpen(false)}
          />
          <CodexResetCreditsSheet
            open={codexResetOpen}
            account={account}
            accountName={accountTitle(account)}
            now={clockNow}
            onClose={() => setCodexResetOpen(false)}
            onConsumed={() => {
              fetchUsageSnapshot(undefined, [account.id])
                .then(snapshot => {
                  const row = snapshot.results?.find(item => item.id === account.id) || null
                  if (row) setUsage(row)
                  setDailyBurn(parseDailyBurnSnapshot(snapshot).dailyBurn[account.id] || null)
                })
                .catch(() => {})
            }}
          />
        </>
      ) : null}
      <CheckinPlansSheet
        entry={plansEntry}
        onClose={() => setPlansEntry(null)}
        onChange={() => {
          fetchUsageSnapshot(undefined, [initialAccount.id])
            .then(snapshot => {
              const row = snapshot.results?.find(item => item.id === initialAccount.id) || null
              if (row) setUsage(row)
              setDailyBurn(parseDailyBurnSnapshot(snapshot).dailyBurn[initialAccount.id] || null)
            })
            .catch(() => {})
        }}
      />
      {confirmDialog}
    </BottomSheet>
  )
}
