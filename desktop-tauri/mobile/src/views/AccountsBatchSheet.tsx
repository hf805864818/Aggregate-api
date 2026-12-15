// 手机端「账号批量操作」面板（底部抽屉）。
//
// 动作与参数口径对齐桌面 `accounts-batch-dialog.tsx`：
//   · proxy / concurrency / rateLimit / usageQuery / enable / disable / remove
//     → POST /api/accounts/batch（body: { action, ids, ...动作字段 }，只带当前动作字段）
//   · refresh → 逐账号 POST /api/accounts/refresh（桌面 accounts-batch-refresh.ts 同款，
//     逐个校验 refreshedId / 账号存在 / 未需重登 / provider 不变）
//   · warmup → GET /api/maintenance/warmup/config + POST /api/maintenance/warmup/manual
//     （桌面 accounts-warmup.tsx 同款）
//   · limiters → POST /api/accounts/batch（limiterMode + limiterGroups，G-15 已接入）。

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  batchAccounts,
  fetchMaintenanceRecord,
  fetchProxyPool,
  fetchUsageSnapshot,
  fetchWarmupConfig,
  refreshAccount,
  runManualWarmup,
  type Account,
  type BatchAccountsPayload,
  type ManualWarmupPayload,
  type ProxyPoolItem,
} from '../core/api'
import {
  BATCH_ACTIONS,
  BATCH_CONCURRENCY_MAX,
  BATCH_RPM_MAX,
  BATCH_RPM_WAIT_DEFAULT,
  BATCH_RPM_WAIT_MAX,
  batchAccountLabel,
  batchActionLabel,
  buildBatchPayload,
  buildWarmupPayload,
  formatUsageInterval,
  hasSelectedWarmupTargets,
  initialWarmupDraft,
  isWarmupRunning,
  refreshAccountTokensBatch,
  resolveBatchTargets,
  resolveWarmupOptions,
  supportsUsageAccount,
  summarizeBatchResult,
  validateBatchResult,
  willDisableAllEnabled,
  type BatchActionId,
  type BatchFormState,
  type BatchProxyDraft,
  type BatchRefreshProgress,
  type BatchSummary,
  type BatchUsageDraft,
  type BatchUsageUnit,
  type BatchWarmupDraft,
} from '../core/accounts-batch'
import {
  LIMITER_BATCH_MODES,
  expressionText,
  limiterBatchModeLabel,
  limiterBatchNeedsRules,
  limiterBatchVerb,
  type LimiterBatchMode,
  type LimiterGroup,
  type LimiterSnapshot,
} from '../core/account-limiter'
import { t } from '../core/i18n'
import { store, useStore } from '../core/store'
import { BottomSheet, CommonCard, CommonSwitch, SegmentedControl, TonalChip } from '../ui/components'
import { PickerSheet, type PickerOption } from '../ui/pickers'
import { GlyphIcon } from '../ui/icons'
import { LimiterSection } from './AccountLimiter'
import {
  USAGE_QUERY_DEFAULT_TIMEOUT,
  USAGE_QUERY_MAX_RETRIES,
  USAGE_QUERY_MAX_TIMEOUT,
  type UsageScheduleMode,
} from '../../../ui-shared/usage-query-settings'
import type {
  MaintenanceDetail,
  WarmupProviderOption,
  WarmupWindowTarget,
} from '../../../ui-shared/maintenance-types'

type Phase = 'edit' | 'confirm' | 'result'

type PreparedOp =
  | { kind: 'batch'; action: BatchActionId; verb: string; payload: BatchAccountsPayload; lines: string[] }
  | { kind: 'refresh'; action: 'refresh'; verb: string; ids: string[]; lines: string[] }
  | { kind: 'warmup'; action: 'warmup'; verb: string; payload: ManualWarmupPayload; lines: string[] }

type ResultState =
  | { kind: 'batch'; action: BatchActionId; verb: string; summary: BatchSummary }
  | { kind: 'warmup'; verb: string; detail: MaintenanceDetail }

const MODEL_PICKER_NONE = null
type ModelPickerState = { providerId: string; groupId: string; title: string; value: string } | null

function proxyDraftLabel(draft: BatchProxyDraft, proxies: ProxyPoolItem[]): string {
  if (draft.mode === 'system') return t('系统代理')
  if (draft.mode === 'direct') return t('直连')
  if (draft.mode === 'pool') {
    const hit = proxies.find(item => item.id === draft.proxyId)
    return hit
      ? hit.name || `${hit.protocol}://${hit.host}:${hit.port}`
      : draft.proxyId
  }
  return `${draft.protocol}://${draft.host.trim()}:${draft.port.trim()}`
}

function windowTargetLabel(target: WarmupWindowTarget): string {
  if (target === '5h') return t('5 小时')
  if (target === 'either') return t('任一')
  return t('每周')
}

function StatTile({
  label,
  value,
  tone,
}: {
  label: string
  value: number
  tone: 'success' | 'warning' | 'danger' | 'neutral'
}) {
  const color =
    tone === 'success'
      ? 'var(--fc-success)'
      : tone === 'warning'
        ? 'var(--fc-warning)'
        : tone === 'danger'
          ? 'var(--fc-danger)'
          : 'var(--fc-text)'
  return (
    <div className='fc-batch-stat'>
      <div className='fc-batch-stat-value' style={{ color }}>
        {value}
      </div>
      <div className='fc-batch-stat-label'>{label}</div>
    </div>
  )
}

export function AccountsBatchSheet({
  accounts,
  allAccounts,
  onClose,
}: {
  accounts: Account[]
  allAccounts: Account[]
  onClose: () => void
}) {
  const { session } = useStore()
  const declaredFeatures = session?.accountFeatures
  const [phase, setPhase] = useState<Phase>('edit')
  const [action, setAction] = useState<BatchActionId>('proxy')
  const [showTargets, setShowTargets] = useState(false)
  const [error, setError] = useState('')

  // 各动作的草稿（切换动作时保留，与桌面一致）
  const [proxyDraft, setProxyDraft] = useState<BatchProxyDraft>(() => ({
    mode: 'system',
    proxyId: '',
    protocol: 'http',
    host: '',
    port: '',
    username: '',
    password: '',
  }))
  const [proxies, setProxies] = useState<ProxyPoolItem[]>([])
  const [concInput, setConcInput] = useState('')
  const [rpmInput, setRpmInput] = useState('')
  const [rpmWaitInput, setRpmWaitInput] = useState(String(BATCH_RPM_WAIT_DEFAULT))
  const [usageDraft, setUsageDraft] = useState<BatchUsageDraft>(() => ({
    enabled: true,
    intervalInput: '',
    unit: 'minutes',
    retriesInput: '3',
    timeoutInput: String(USAGE_QUERY_DEFAULT_TIMEOUT),
    scheduleMode: 'global',
  }))
  const [limiterMode, setLimiterMode] = useState<LimiterBatchMode>('append')
  const [limiterDraft, setLimiterDraft] = useState<LimiterGroup[]>([])
  const [limiterSnapshot, setLimiterSnapshot] = useState<LimiterSnapshot>({})

  // 预热
  const [warmupLoading, setWarmupLoading] = useState(false)
  const [warmupError, setWarmupError] = useState('')
  const [warmupProviders, setWarmupProviders] = useState<WarmupProviderOption[]>([])
  const [warmupDraft, setWarmupDraft] = useState<BatchWarmupDraft>(() => initialWarmupDraft())
  const [modelPicker, setModelPicker] = useState<ModelPickerState>(MODEL_PICKER_NONE)

  const [preparedOp, setPreparedOp] = useState<PreparedOp | null>(null)
  const [result, setResult] = useState<ResultState | null>(null)
  const [busy, setBusy] = useState(false)
  const [refreshProgress, setRefreshProgress] = useState<BatchRefreshProgress | null>(null)
  const pollTimerRef = useRef<number | null>(null)

  const stopWarmupPolling = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearTimeout(pollTimerRef.current)
      pollTimerRef.current = null
    }
  }, [])
  useEffect(() => () => stopWarmupPolling(), [stopWarmupPolling])

  const { targets, skipped } = useMemo(
    () => resolveBatchTargets(action, accounts, declaredFeatures, { mode: limiterMode, groups: limiterDraft }),
    [action, accounts, declaredFeatures, limiterMode, limiterDraft],
  )
  const targetsKey = useMemo(() => targets.map(item => item.id).join('\u0000'), [targets])
  const limiterAllowBalance = useMemo(
    () => accounts.some(item => supportsUsageAccount(item, declaredFeatures)),
    [accounts, declaredFeatures],
  )
  const limiterProvider = useMemo(
    () => accounts.length > 0 && accounts.every(item => (item.provider || '') === (accounts[0].provider || ''))
      ? accounts[0].provider
      : undefined,
    [accounts],
  )

  useEffect(() => {
    const controller = new AbortController()
    fetchProxyPool(controller.signal)
      .then(pool => setProxies((pool.items || []).filter(item => item.enabled !== false)))
      .catch(() => {})
    return () => controller.abort()
  }, [])

  useEffect(() => {
    if (action !== 'limiters') return
    const controller = new AbortController()
    fetchUsageSnapshot(controller.signal)
      .then(snap => setLimiterSnapshot(snap))
      .catch(() => {})
    return () => controller.abort()
  }, [action])

  useEffect(() => {
    if (action !== 'warmup' || !targetsKey) {
      setWarmupLoading(false)
      setWarmupError('')
      setWarmupProviders([])
      setWarmupDraft(initialWarmupDraft())
      return
    }
    let alive = true
    setWarmupLoading(true)
    setWarmupError('')
    fetchWarmupConfig()
      .then(payload => {
        if (!alive) return
        const resolved = resolveWarmupOptions(payload, targetsKey.split('\u0000'))
        setWarmupProviders(resolved.providers)
        setWarmupDraft(resolved.draft)
      })
      .catch(err => {
        if (!alive) return
        setWarmupProviders([])
        const message = err instanceof Error ? err.message : ''
        setWarmupError(message ? t(message) : t('当前网关不支持账号预热，请先更新网关'))
      })
      .finally(() => {
        if (alive) setWarmupLoading(false)
      })
    return () => {
      alive = false
    }
  }, [action, targetsKey])

  const modelPickerOptions: PickerOption[] = useMemo(() => {
    if (!modelPicker) return []
    const provider = warmupProviders.find(item => item.id === modelPicker.providerId)
    const group = provider?.groups.find(item => item.id === modelPicker.groupId)
    const models = group
      ? (group.models?.length ? group.models : (modelPicker.value ? [modelPicker.value] : []))
      : []
    return models.map(model => ({ value: model, label: model }))
  }, [modelPicker, warmupProviders])

  const allEnabledWarning = useMemo(
    () => willDisableAllEnabled(allAccounts, accounts.map(item => item.id), action),
    [allAccounts, accounts, action],
  )

  const startWarmupPolling = useCallback(
    (id: string) => {
      stopWarmupPolling()
      const tick = async () => {
        try {
          const detail = await fetchMaintenanceRecord(id)
          setResult(prev => (prev && prev.kind === 'warmup' ? { ...prev, detail } : prev))
          if (!isWarmupRunning(detail)) {
            stopWarmupPolling()
            void store.refresh(true)
            return
          }
        } catch {
          /* 下次轮询重试 */
        }
        pollTimerRef.current = window.setTimeout(() => {
          void tick()
        }, 1800)
      }
      pollTimerRef.current = window.setTimeout(() => {
        void tick()
      }, 1800)
    },
    [stopWarmupPolling],
  )

  function toggleWarmupGroup(providerId: string, groupId: string, defaultModel: string, checked: boolean): void {
    setWarmupDraft(prev => {
      const providerTargets = { ...(prev.targets[providerId] || {}) }
      if (checked) {
        if (defaultModel) providerTargets[groupId] = providerTargets[groupId] || defaultModel
      } else {
        delete providerTargets[groupId]
      }
      const nextTargets = { ...prev.targets }
      if (Object.keys(providerTargets).length > 0) nextTargets[providerId] = providerTargets
      else delete nextTargets[providerId]
      return { ...prev, targets: nextTargets }
    })
  }

  function describePayloadLines(act: BatchActionId, payload: BatchAccountsPayload): string[] {
    if (act === 'proxy') {
      return [`${t('代理方式')}：${proxyDraftLabel(proxyDraft, proxies)}`]
    }
    if (act === 'concurrency') {
      const value = Number(payload.maxConcurrent) || 0
      return [`${t('并发上限')}：${value === 0 ? t('不限') : String(value)}`]
    }
    if (act === 'rateLimit') {
      const rpm = Number(payload.maxRpm) || 0
      const lines = [`${t('请求速率上限（RPM）')}：${rpm === 0 ? t('不限') : String(rpm)}`]
      if (rpm > 0) {
        lines.push(`${t('超速最长等待（秒）')}：${Number(payload.rpmWaitSeconds) || 0}`)
      }
      return lines
    }
    if (act === 'usageQuery' && payload.usageQuery) {
      const uq = payload.usageQuery
      const lines = [`${t('自动查询余额')}：${uq.enabled ? t('开启') : t('关闭')}`]
      if (uq.enabled) {
        lines.push(`${t('查询间隔')}：${formatUsageInterval(uq.interval)}`)
        lines.push(
          `${t('调度模式')}：${uq.scheduleMode === 'fixed' ? t('严格固定间隔') : t('遵循全局策略')}`,
        )
      }
      lines.push(`${t('整轮查询时限')}：${uq.timeoutSeconds ?? USAGE_QUERY_DEFAULT_TIMEOUT} ${t('秒')}`)
      lines.push(`${t('失败重试次数')}：${uq.retries}`)
      return lines
    }
    if (act === 'limiters') {
      const mode = payload.limiterMode || 'append'
      const lines = [`${t('规则操作')}：${limiterBatchModeLabel(mode)}`]
      if (limiterBatchNeedsRules(mode)) {
        const groups = payload.limiterGroups || []
        lines.push(t('已配置 {n} 个条件组', { n: groups.length }))
        groups.forEach((group, index) => {
          lines.push(
            `${t('条件组 {n}', { n: index + 1 })}：${expressionText(group.conditions, undefined, limiterSnapshot, limiterProvider)}`,
          )
          lines.push(
            `  ${t('触发动作')}：${group.action === 'disable' ? t('禁用整个账号（手动恢复）') : t('跳过（自动恢复）')}`
            + (group.action === 'skip'
              ? ` · ${group.target === 'account' ? t('整个账号') : t('命中条件的模型')}`
              : ''),
          )
        })
      } else if (mode === 'enable' || mode === 'disable') {
        lines.push(t('仅统一修改现有规则的开关，保留阈值、动作和重置方式；不改变账号的启用状态。'))
      } else if (mode === 'clear') {
        lines.push(t('清空全部规则'))
      }
      return lines
    }
    if (act === 'enable') {
      return [t('启用全部 {count} 个账号并恢复参与转发。', { count: targets.length })]
    }
    if (act === 'disable') {
      return [t('禁用全部 {count} 个账号，保留凭证与配置。', { count: targets.length })]
    }
    if (act === 'remove') {
      return [t('永久删除 {count} 个账号及登录态，执行前会再次确认。', { count: targets.length })]
    }
    return []
  }

  function describeWarmupLines(): string[] {
    const selections: string[] = []
    for (const provider of warmupProviders) {
      for (const group of provider.groups || []) {
        const model = warmupDraft.targets[provider.id]?.[group.id]
        if (!model) continue
        const label = warmupProviders.length > 1 ? `${provider.label} · ${group.name}` : group.name
        selections.push(`${label}：${model}`)
      }
    }
    const lines: string[] = [
      `${t('预热配额组与模型')}：`,
      ...(selections.length ? selections : [`  ${t('无')}`]),
      `${t('预热提示词')}：${warmupDraft.prompt.trim() || t('你好')}`,
      `${t('仅预热满额（100%）未计时窗口')}：${warmupDraft.onlyFullWindow ? t('是') : t('否')}`,
    ]
    if (warmupDraft.onlyFullWindow) {
      lines.push(`${t('判定依据')}：${windowTargetLabel(warmupDraft.windowTarget)}`)
    }
    return lines
  }

  function prepareOperation(): PreparedOp | { error: string } {
    if (!accounts.length) return { error: t('没有选中的账号') }
    if (!targets.length) return { error: t('没有适用于本次操作的账号') }
    const verb = action === 'limiters' ? limiterBatchVerb(limiterMode) : batchActionLabel(action)
    if (action === 'refresh') {
      return {
        kind: 'refresh',
        action: 'refresh',
        verb,
        ids: accounts.map(item => item.id),
        lines: [t('逐个刷新 {count} 个账号的 Token（未到期也会尝试），不改其他配置。', { count: targets.length })],
      }
    }
    if (action === 'warmup') {
      if (warmupLoading) return { error: t('正在读取可预热的配额分组…') }
      if (warmupError) return { error: warmupError }
      if (!hasSelectedWarmupTargets(warmupDraft)) {
        return { error: t('请至少勾选一个要预热的配额分组') }
      }
      return {
        kind: 'warmup',
        action: 'warmup',
        verb,
        payload: buildWarmupPayload(targets.map(item => item.id), warmupDraft),
        lines: describeWarmupLines(),
      }
    }
    const form: BatchFormState = {
      action,
      proxy: proxyDraft,
      concInput,
      rpmInput,
      rpmWaitInput,
      usage: usageDraft,
      limiterMode,
      limiterGroups: limiterDraft,
    }
    const built = buildBatchPayload(accounts.map(item => item.id), form)
    if ('error' in built) return { error: built.error }
    return {
      kind: 'batch',
      action,
      verb,
      payload: built.payload,
      lines: describePayloadLines(action, built.payload),
    }
  }

  function goConfirm(): void {
    const prepared = prepareOperation()
    if ('error' in prepared) {
      setError(prepared.error)
      store.toast(prepared.error, 'danger')
      return
    }
    setError('')
    setPreparedOp(prepared)
    setPhase('confirm')
    setModelPicker(MODEL_PICKER_NONE)
  }

  async function execute(): Promise<void> {
    if (!preparedOp || busy) return
    setBusy(true)
    setError('')
    try {
      if (preparedOp.kind === 'refresh') {
        setRefreshProgress({ completed: 0, total: preparedOp.ids.length, name: '' })
        const data = await refreshAccountTokensBatch(
          preparedOp.ids,
          accounts,
          refreshAccount,
          progress => setRefreshProgress(progress),
        )
        setResult({
          kind: 'batch',
          action: 'refresh',
          verb: preparedOp.verb,
          summary: summarizeBatchResult('refresh', data),
        })
      } else if (preparedOp.kind === 'warmup') {
        const detail = await runManualWarmup(preparedOp.payload)
        setResult({ kind: 'warmup', verb: preparedOp.verb, detail })
        if (isWarmupRunning(detail)) startWarmupPolling(detail.id)
      } else {
        const raw = await batchAccounts(preparedOp.payload)
        const data = validateBatchResult(raw, preparedOp.payload)
        setResult({
          kind: 'batch',
          action: preparedOp.action,
          verb: preparedOp.verb,
          summary: summarizeBatchResult(preparedOp.action, data),
        })
      }
      setPhase('result')
      void store.refresh(true)
    } catch (err) {
      const rawMessage = err instanceof Error ? err.message : String(err)
      const shown = t(rawMessage)
      setError(shown)
      store.toast(shown, 'danger')
    } finally {
      setBusy(false)
      setRefreshProgress(null)
    }
  }

  function resultItemLabel(item: { id?: string; name?: string }): string {
    if (item.name) return item.name
    const hit = accounts.find(account => account.id === item.id)
    return (hit && batchAccountLabel(hit)) || item.id || ''
  }

  const requestClose = () => {
    if (busy) return
    onClose()
  }

  const confirmLabel =
    preparedOp?.action === 'remove'
      ? t('确认删除')
      : preparedOp?.action === 'disable'
        ? t('确认禁用')
        : preparedOp?.action === 'limiters'
          ? preparedOp.verb
          : t('确认执行')
  const confirmDanger = preparedOp?.action === 'remove'
    || (preparedOp?.action === 'limiters' && (limiterMode === 'replace' || limiterMode === 'clear'))

  const footer =
    phase === 'edit' ? (
      <button
        type='button'
        className='fc-btn is-primary'
        style={{ width: '100%' }}
        disabled={busy || targets.length === 0}
        onClick={goConfirm}
      >
        {t('下一步')}
      </button>
    ) : phase === 'confirm' ? (
      <>
        <button
          type='button'
          className='fc-btn'
          style={{ flex: 1 }}
          disabled={busy}
          onClick={() => {
            setPhase('edit')
            setError('')
          }}
        >
          {t('返回修改')}
        </button>
        <button
          type='button'
          className={`fc-btn ${confirmDanger ? 'is-danger' : 'is-primary'}`}
          style={{ flex: 1.4 }}
          disabled={busy || !preparedOp}
          onClick={() => void execute()}
        >
          {busy ? t('执行中…') : confirmLabel}
        </button>
      </>
    ) : (
      <button type='button' className='fc-btn is-primary' style={{ width: '100%' }} onClick={requestClose}>
        {t('完成')}
      </button>
    )

  const title =
    phase === 'edit'
      ? t('批量操作 · 已选 {count} 个账号', { count: accounts.length })
      : phase === 'confirm'
        ? t('确认批量操作')
        : t('操作结果')

  const skippedNames = skipped
    .map(item => `${batchAccountLabel(item.account)}（${item.reason}）`)
    .join(t('；'))

  const failedWarmupItems =
    result?.kind === 'warmup'
      ? (result.detail.results || []).filter(item => item.status === 'failed')
      : []

  return (
    <>
      <BottomSheet open title={title} onClose={requestClose} footer={footer}>
        {error ? (
          <div
            className='fc-inner-block'
            role='alert'
            style={{ color: 'var(--fc-danger)', fontSize: 12.5, fontWeight: 600, lineHeight: 1.5 }}
          >
            {error}
          </div>
        ) : null}

        {phase === 'edit' ? (
          <>
            <CommonCard>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span style={{ fontWeight: 700, fontSize: 13.5 }}>
                  {t('作用 {count} 个账号', { count: targets.length })}
                </span>
                {skipped.length ? (
                  <TonalChip tone='warning'>{t('跳过 {count}', { count: skipped.length })}</TonalChip>
                ) : null}
                <button
                  type='button'
                  className='fc-btn is-sm is-pill is-tonal'
                  style={{ marginLeft: 'auto', height: 28, padding: '0 10px', fontSize: 12 }}
                  onClick={() => setShowTargets(value => !value)}
                >
                  {showTargets ? t('收起') : t('名单')}
                </button>
              </div>
              <div
                title={targets.map(batchAccountLabel).join(t('、'))}
                style={{
                  fontSize: 12,
                  color: 'var(--fc-text-secondary)',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {targets.map(batchAccountLabel).join(t('、')) || t('没有适用于本次操作的账号')}
              </div>
              {showTargets ? (
                <div className='fc-inner-block' style={{ fontSize: 12, lineHeight: 1.55 }}>
                  <div>
                    {t('生效：{names}', {
                      names: targets.map(batchAccountLabel).join(t('、')) || t('无'),
                    })}
                  </div>
                  {skipped.length ? (
                    <div style={{ color: 'var(--fc-warning)', marginTop: 4 }}>
                      {action === 'warmup'
                        ? t('已禁用跳过：{names}', {
                            names: skipped.map(item => batchAccountLabel(item.account)).join(t('、')),
                          })
                        : t('不支持余额查询跳过：{names}', {
                            names: skipped.map(item => batchAccountLabel(item.account)).join(t('、')),
                          })}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </CommonCard>

            <CommonCard>
              <div style={{ fontSize: 13.5, fontWeight: 700 }}>{t('批量动作')}</div>
              <div className='fc-batch-chips' role='radiogroup' aria-label={t('批量动作')}>
                {BATCH_ACTIONS.map(item => {
                  const active = action === item.id
                  return (
                    <button
                      key={item.id}
                      type='button'
                      role='radio'
                      aria-checked={active}
                      disabled={busy || Boolean(item.unavailable)}
                      className={`fc-filter-pill fc-batch-chip ${active ? 'is-active' : ''} ${item.danger ? 'is-danger' : ''}`}
                      onClick={() => {
                        setAction(item.id)
                        setError('')
                        setPhase('edit')
                        setPreparedOp(null)
                      }}
                    >
                      <span>{batchActionLabel(item.id)}</span>
                      {item.unavailable ? <span className='fc-batch-soon'>{t('暂缺')}</span> : null}
                    </button>
                  )
                })}
              </div>
              {BATCH_ACTIONS.some(item => item.unavailable) ? (
                <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.5 }}>
                  {t('限制器暂缺：手机端尚未接入限制器数据模型')}
                </div>
              ) : null}
            </CommonCard>

            {action === 'proxy' ? (
              <CommonCard>
                <div style={{ fontSize: 13.5, fontWeight: 700 }}>{t('代理方式')}</div>
                <div className='fc-batch-chips'>
                  {(['system', 'direct', 'pool', 'custom'] as const).map(mode => (
                    <button
                      key={mode}
                      type='button'
                      className={`fc-filter-pill fc-batch-chip ${proxyDraft.mode === mode ? 'is-active' : ''}`}
                      onClick={() => setProxyDraft(prev => ({ ...prev, mode }))}
                    >
                      {mode === 'system'
                        ? t('系统代理')
                        : mode === 'direct'
                          ? t('直连')
                          : mode === 'pool'
                            ? t('已保存的代理')
                            : t('自定义代理')}
                    </button>
                  ))}
                </div>
                {proxyDraft.mode === 'pool' ? (
                  proxies.length ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      {proxies.map(proxy => {
                        const active = proxyDraft.proxyId === proxy.id
                        const address = `${proxy.protocol}://${proxy.host}:${proxy.port}`
                        return (
                          <button
                            key={proxy.id}
                            type='button'
                            className={`fc-filter-pill ${active ? 'is-active' : ''}`}
                            style={{
                              justifyContent: 'space-between',
                              height: 'auto',
                              minHeight: 34,
                              padding: '6px 12px',
                            }}
                            onClick={() => setProxyDraft(prev => ({ ...prev, proxyId: proxy.id }))}
                          >
                            <span
                              style={{
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                                minWidth: 0,
                              }}
                            >
                              {proxy.name || address}
                            </span>
                            {proxy.name ? (
                              <span style={{ fontSize: 11, opacity: 0.7, marginLeft: 8, flex: 'none' }}>
                                {address}
                              </span>
                            ) : null}
                          </button>
                        )
                      })}
                    </div>
                  ) : (
                    <div className='fc-inner-block' style={{ fontSize: 12, color: 'var(--fc-text-tertiary)' }}>
                      {t('还没有已保存的代理')}
                    </div>
                  )
                ) : null}
                {proxyDraft.mode === 'custom' ? (
                  <>
                    <SegmentedControl<'http' | 'socks5'>
                      inCard
                      options={[
                        { id: 'http', label: 'HTTP' },
                        { id: 'socks5', label: 'SOCKS5' },
                      ]}
                      value={proxyDraft.protocol}
                      onChange={protocol => setProxyDraft(prev => ({ ...prev, protocol }))}
                    />
                    <input
                      className='fc-input'
                      placeholder={t('代理主机地址')}
                      value={proxyDraft.host}
                      onChange={event => setProxyDraft(prev => ({ ...prev, host: event.target.value }))}
                    />
                    <input
                      className='fc-input'
                      type='number'
                      inputMode='numeric'
                      min={1}
                      max={65535}
                      placeholder={t('端口')}
                      value={proxyDraft.port}
                      onChange={event => setProxyDraft(prev => ({ ...prev, port: event.target.value }))}
                    />
                    <input
                      className='fc-input'
                      placeholder={t('用户名（可选）')}
                      value={proxyDraft.username}
                      onChange={event => setProxyDraft(prev => ({ ...prev, username: event.target.value }))}
                    />
                    <input
                      className='fc-input'
                      type='password'
                      placeholder={t('密码（可选）')}
                      value={proxyDraft.password}
                      onChange={event => setProxyDraft(prev => ({ ...prev, password: event.target.value }))}
                    />
                  </>
                ) : null}
                {proxyDraft.mode === 'system' ? (
                  <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
                    {t('使用网关所在机的系统代理')}
                  </div>
                ) : null}
                {proxyDraft.mode === 'direct' ? (
                  <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
                    {t('不使用代理，直接连接上游')}
                  </div>
                ) : null}
              </CommonCard>
            ) : null}

            {action === 'concurrency' ? (
              <CommonCard>
                <div style={{ fontSize: 13.5, fontWeight: 700 }}>{t('并发上限')}</div>
                <input
                  className='fc-input'
                  type='number'
                  inputMode='numeric'
                  min={0}
                  max={BATCH_CONCURRENCY_MAX}
                  step={1}
                  placeholder={t('0 = 不限')}
                  value={concInput}
                  onChange={event => setConcInput(event.target.value)}
                />
                <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
                  {t('0 = 不限')}
                </div>
              </CommonCard>
            ) : null}

            {action === 'rateLimit' ? (
              <CommonCard>
                <div style={{ fontSize: 13.5, fontWeight: 700 }}>{t('请求速率上限（RPM）')}</div>
                <input
                  className='fc-input'
                  type='number'
                  inputMode='numeric'
                  min={0}
                  max={BATCH_RPM_MAX}
                  step={1}
                  placeholder={t('每分钟次数')}
                  value={rpmInput}
                  onChange={event => setRpmInput(event.target.value)}
                />
                <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>{t('0 = 不限')}</div>
                {Number(rpmInput) > 0 ? (
                  <>
                    <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)', fontWeight: 600 }}>
                      {t('超速最长等待（秒）')}
                    </span>
                    <input
                      className='fc-input'
                      type='number'
                      inputMode='numeric'
                      min={0}
                      max={BATCH_RPM_WAIT_MAX}
                      step={1}
                      placeholder={String(BATCH_RPM_WAIT_DEFAULT)}
                      value={rpmWaitInput}
                      onChange={event => setRpmWaitInput(event.target.value)}
                    />
                    <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
                      {t('0 = 不等待')}
                    </div>
                  </>
                ) : null}
              </CommonCard>
            ) : null}

            {action === 'usageQuery' ? (
              <CommonCard>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                  <div style={{ fontSize: 13.5, fontWeight: 700 }}>{t('自动查询余额')}</div>
                  <CommonSwitch
                    checked={usageDraft.enabled}
                    onChange={enabled => setUsageDraft(prev => ({ ...prev, enabled }))}
                  />
                </div>
                {usageDraft.enabled ? (
                  <>
                    <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)', fontWeight: 600 }}>
                      {t('查询间隔')}
                    </span>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                      <input
                        className='fc-input'
                        type='number'
                        inputMode='numeric'
                        min={1}
                        step={1}
                        style={{ width: 100, flex: 'none' }}
                        value={usageDraft.intervalInput}
                        onChange={event =>
                          setUsageDraft(prev => ({ ...prev, intervalInput: event.target.value }))
                        }
                      />
                      <div style={{ flex: 1 }}>
                        <SegmentedControl<BatchUsageUnit>
                          inCard
                          options={[
                            { id: 'seconds', label: t('秒') },
                            { id: 'minutes', label: t('分钟') },
                            { id: 'hours', label: t('小时') },
                          ]}
                          value={usageDraft.unit}
                          onChange={unit => setUsageDraft(prev => ({ ...prev, unit }))}
                        />
                      </div>
                    </div>
                    <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
                      {t('30 秒 ~ 24 小时（默认 10 分钟）')}
                    </div>
                    <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)', fontWeight: 600 }}>
                      {t('调度模式')}
                    </span>
                    <SegmentedControl<UsageScheduleMode>
                      inCard
                      options={[
                        { id: 'global', label: t('遵循全局策略') },
                        { id: 'fixed', label: t('严格固定间隔') },
                      ]}
                      value={usageDraft.scheduleMode}
                      onChange={scheduleMode => setUsageDraft(prev => ({ ...prev, scheduleMode }))}
                    />
                  </>
                ) : (
                  <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.45 }}>
                    {t('关闭自动查询后，余额限制器只能使用上次读数；手动查询仍可用。')}
                  </div>
                )}
                <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)', fontWeight: 600 }}>
                  {t('整轮查询时限')}
                </span>
                <input
                  className='fc-input'
                  type='number'
                  inputMode='numeric'
                  min={15}
                  max={USAGE_QUERY_MAX_TIMEOUT}
                  step={1}
                  placeholder={String(USAGE_QUERY_DEFAULT_TIMEOUT)}
                  value={usageDraft.timeoutInput}
                  onChange={event => setUsageDraft(prev => ({ ...prev, timeoutInput: event.target.value }))}
                />
                <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.45 }}>
                  {t('秒；默认 60 秒，包含重试等待，多步骤查询可适当延长。')}
                </div>
                <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)', fontWeight: 600 }}>
                  {t('失败重试次数')}
                </span>
                <input
                  className='fc-input'
                  type='number'
                  inputMode='numeric'
                  min={0}
                  max={USAGE_QUERY_MAX_RETRIES}
                  step={1}
                  value={usageDraft.retriesInput}
                  onChange={event => setUsageDraft(prev => ({ ...prev, retriesInput: event.target.value }))}
                />
                <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.45 }}>
                  {t('只重试临时故障；次数与整轮时间上限任一用尽即停止，凭证错误不重试。')}
                </div>
              </CommonCard>
            ) : null}

            {action === 'limiters' ? (
              <CommonCard>
                <div style={{ fontSize: 13.5, fontWeight: 700 }}>{t('规则操作')}</div>
                <div className='fc-batch-chips' role='radiogroup' aria-label={t('规则操作')}>
                  {LIMITER_BATCH_MODES.map(mode => (
                    <button
                      key={mode}
                      type='button'
                      role='radio'
                      aria-checked={limiterMode === mode}
                      className={`fc-filter-pill fc-batch-chip ${limiterMode === mode ? 'is-active' : ''}`}
                      onClick={() => {
                        setLimiterMode(mode)
                        setError('')
                      }}
                    >
                      {limiterBatchModeLabel(mode)}
                    </button>
                  ))}
                </div>
                {limiterMode === 'append' ? (
                  <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.5 }}>
                    {t('保留各账号原有规则，只追加下面的规则；完全相同的规则不会重复添加。')}
                  </div>
                ) : null}
                {limiterMode === 'enable' || limiterMode === 'disable' ? (
                  <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.5 }}>
                    {t('仅统一修改现有规则的开关，保留阈值、动作和重置方式；不改变账号的启用状态。')}
                  </div>
                ) : null}
                {limiterMode === 'clear' ? (
                  <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.5 }}>
                    {t('清空全部规则')}
                  </div>
                ) : null}
                {limiterBatchNeedsRules(limiterMode) ? (
                  <>
                    <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.5 }}>
                      {t('跨账号批量配置仅支持通用条件；套餐实例不能直接复制到其他账号。')}
                    </div>
                    {!limiterDraft.length ? (
                      <div className='fc-inner-block' style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.5 }}>
                        {t('还没有批量规则，请先添加限制或从所选账号复制。')}
                      </div>
                    ) : null}
                    <LimiterSection
                      account={undefined}
                      provider={limiterProvider}
                      draft={limiterDraft}
                      onChange={setLimiterDraft}
                      snapshot={limiterSnapshot}
                      allowBalance={limiterAllowBalance}
                      context='batch'
                    />
                  </>
                ) : null}
              </CommonCard>
            ) : null}

            {action === 'warmup' ? (
              <CommonCard>
                <div style={{ fontSize: 13.5, fontWeight: 700 }}>{t('预热配额组与模型')}</div>
                {warmupLoading ? (
                  <div style={{ fontSize: 12, color: 'var(--fc-text-tertiary)' }}>
                    {t('正在读取可预热的配额分组…')}
                  </div>
                ) : warmupError ? (
                  <div style={{ fontSize: 12, color: 'var(--fc-danger)' }}>{warmupError}</div>
                ) : warmupProviders.length === 0 ? (
                  <div style={{ fontSize: 12, color: 'var(--fc-text-tertiary)' }}>
                    {t('所选账号没有可预热的配额分组')}
                  </div>
                ) : (
                  <>
                    {warmupProviders.flatMap(provider =>
                      (provider.groups || []).map(group => {
                        const checked = Boolean(warmupDraft.targets[provider.id]?.[group.id])
                        const currentModel =
                          warmupDraft.targets[provider.id]?.[group.id]
                          || group.defaultModel
                          || group.models?.[0]
                          || ''
                        const models = group.models?.length
                          ? group.models
                          : currentModel
                            ? [currentModel]
                            : []
                        const label =
                          warmupProviders.length > 1 ? `${provider.label} · ${group.name}` : group.name
                        return (
                          <div
                            key={`${provider.id}:${group.id}`}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 8,
                              padding: '8px 10px',
                              borderRadius: 'var(--fc-r-md)',
                              background: 'var(--fc-block)',
                            }}
                          >
                            <button
                              type='button'
                              className={`fc-select-dot ${checked ? 'is-selected' : ''}`}
                              aria-pressed={checked}
                              aria-label={label}
                              disabled={!currentModel && models.length === 0}
                              onClick={() =>
                                toggleWarmupGroup(provider.id, group.id, currentModel, !checked)
                              }
                            >
                              {checked ? <GlyphIcon name='check' size={14} /> : null}
                            </button>
                            <span
                              style={{
                                fontSize: 12.5,
                                fontWeight: 600,
                                flex: 1,
                                minWidth: 0,
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {label}
                            </span>
                            {models.length > 0 ? (
                              <button
                                type='button'
                                className='fc-btn is-sm'
                                style={{
                                  height: 28,
                                  padding: '0 8px',
                                  fontSize: 11,
                                  maxWidth: 150,
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                  whiteSpace: 'nowrap',
                                }}
                                disabled={!checked}
                                onClick={() =>
                                  setModelPicker({
                                    providerId: provider.id,
                                    groupId: group.id,
                                    title: label,
                                    value: currentModel,
                                  })
                                }
                              >
                                {currentModel || t('选择模型')}
                              </button>
                            ) : (
                              <span style={{ fontSize: 11, color: 'var(--fc-text-tertiary)' }}>
                                {t('暂无可用对话模型')}
                              </span>
                            )}
                          </div>
                        )
                      }),
                    )}
                    <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)', fontWeight: 600 }}>
                      {t('预热提示词')}
                    </span>
                    <input
                      className='fc-input'
                      value={warmupDraft.prompt}
                      placeholder={t('你好')}
                      onChange={event =>
                        setWarmupDraft(prev => ({ ...prev, prompt: event.target.value }))
                      }
                    />
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 10,
                      }}
                    >
                      <div>
                        <div style={{ fontSize: 12.5, fontWeight: 600 }}>
                          {t('仅预热满额（100%）未计时窗口')}
                        </div>
                        <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
                          {t('已在倒计时中的自动跳过')}
                        </div>
                      </div>
                      <CommonSwitch
                        checked={warmupDraft.onlyFullWindow}
                        onChange={onlyFullWindow =>
                          setWarmupDraft(prev => ({ ...prev, onlyFullWindow }))
                        }
                      />
                    </div>
                    {warmupDraft.onlyFullWindow ? (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                        <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)', fontWeight: 600 }}>
                          {t('判定依据')}
                        </span>
                        <SegmentedControl<WarmupWindowTarget>
                          inCard
                          options={[
                            { id: 'weekly', label: t('每周') },
                            { id: '5h', label: t('5 小时') },
                            { id: 'either', label: t('任一') },
                          ]}
                          value={warmupDraft.windowTarget}
                          onChange={windowTarget =>
                            setWarmupDraft(prev => ({ ...prev, windowTarget }))
                          }
                        />
                      </div>
                    ) : null}
                  </>
                )}
              </CommonCard>
            ) : null}

            {action === 'refresh' ? (
              <CommonCard>
                <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)', lineHeight: 1.55 }}>
                  {t('逐个刷新 {count} 个账号的 Token（未到期也会尝试），不改其他配置。', {
                    count: targets.length,
                  })}
                </div>
              </CommonCard>
            ) : null}
            {action === 'enable' ? (
              <CommonCard>
                <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)', lineHeight: 1.55 }}>
                  {t('启用全部 {count} 个账号并恢复参与转发。', { count: targets.length })}
                </div>
              </CommonCard>
            ) : null}
            {action === 'disable' ? (
              <CommonCard>
                <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)', lineHeight: 1.55 }}>
                  {t('禁用全部 {count} 个账号，保留凭证与配置。', { count: targets.length })}
                </div>
              </CommonCard>
            ) : null}
            {action === 'remove' ? (
              <CommonCard>
                <div style={{ fontSize: 12.5, color: 'var(--fc-danger)', lineHeight: 1.55 }}>
                  {t('永久删除 {count} 个账号及登录态，执行前会再次确认。', { count: targets.length })}
                </div>
              </CommonCard>
            ) : null}
          </>
        ) : null}

        {phase === 'confirm' && preparedOp ? (
          <>
            <CommonCard>
              <div style={{ fontSize: 14, fontWeight: 700 }}>{t('确认批量操作')}</div>
              <div className='fc-inner-block' style={{ fontSize: 12.5, lineHeight: 1.55 }}>
                <div>
                  <strong>{t('动作')}：</strong>
                  {preparedOp.verb}
                </div>
                <div>
                  <strong>{t('作用账号')}：</strong>
                  {t('{n} 个', { n: targets.length })}
                </div>
                <div style={{ color: 'var(--fc-text-secondary)', wordBreak: 'break-word' }}>
                  {targets.map(batchAccountLabel).join(t('、'))}
                </div>
                {skipped.length ? (
                  <div style={{ color: 'var(--fc-warning)', marginTop: 6, wordBreak: 'break-word' }}>
                    <strong>{t('跳过名单')}：</strong>
                    {skippedNames}
                  </div>
                ) : null}
              </div>
              <div className='fc-inner-block' style={{ fontSize: 12.5, lineHeight: 1.55 }}>
                {preparedOp.lines.map((line, index) =>
                  line === '' ? (
                    <div key={index} style={{ height: 4 }} />
                  ) : (
                    <div key={index}>{line}</div>
                  ),
                )}
              </div>
              {preparedOp.action === 'remove' ? (
                <div
                  className='fc-inner-block'
                  style={{
                    color: 'var(--fc-danger)',
                    fontSize: 12.5,
                    fontWeight: 600,
                    lineHeight: 1.5,
                  }}
                >
                  {t('确定删除选中的 {count} 个账号？此操作不可恢复，账号的登录态会一并移除。', {
                    count: targets.length,
                  })}
                </div>
              ) : null}
              {preparedOp.action === 'limiters' && limiterMode === 'replace' ? (
                <div
                  className='fc-inner-block'
                  style={{
                    color: 'var(--fc-danger)',
                    fontSize: 12.5,
                    fontWeight: 600,
                    lineHeight: 1.5,
                  }}
                >
                  {t('即将替换 {count} 个账号的全部限制规则，原有规则不会保留。', {
                    count: targets.length,
                  })}
                </div>
              ) : null}
              {preparedOp.action === 'limiters' && limiterMode === 'clear' ? (
                <div
                  className='fc-inner-block'
                  style={{
                    color: 'var(--fc-danger)',
                    fontSize: 12.5,
                    fontWeight: 600,
                    lineHeight: 1.5,
                  }}
                >
                  {t('即将清空 {count} 个账号的全部限制规则；余额与 Token 将不再设限，已禁用的账号不会自动启用。', {
                    count: targets.length,
                  })}
                </div>
              ) : null}
              {allEnabledWarning ? (
                <div
                  className='fc-inner-block'
                  style={{
                    color: 'var(--fc-danger)',
                    fontSize: 12.5,
                    fontWeight: 600,
                    lineHeight: 1.5,
                  }}
                >
                  <div>
                    {t('全部启用中的账号将被{what}', {
                      what: preparedOp.action === 'remove' ? t('删除') : t('禁用'),
                    })}
                  </div>
                  <div style={{ marginTop: 4 }}>
                    {t('这会{what}所有启用中的账号，转发将不可用。确定继续？', {
                      what: preparedOp.action === 'remove' ? t('删除') : t('禁用'),
                    })}
                  </div>
                </div>
              ) : null}
              {refreshProgress ? (
                <div className='fc-inner-block' role='status' style={{ fontSize: 12, lineHeight: 1.5 }}>
                  <div>
                    {t('刷新 Token：已处理 {completed}/{total} 个，当前账号：{name}', {
                      completed: refreshProgress.completed,
                      total: refreshProgress.total,
                      name: refreshProgress.name,
                    })}
                  </div>
                  <div
                    style={{
                      marginTop: 6,
                      height: 6,
                      borderRadius: 999,
                      background: 'var(--fc-inset)',
                      overflow: 'hidden',
                    }}
                  >
                    <div
                      style={{
                        width: `${refreshProgress.total ? Math.round((refreshProgress.completed / refreshProgress.total) * 100) : 0}%`,
                        height: '100%',
                        background: 'var(--fc-primary)',
                      }}
                    />
                  </div>
                </div>
              ) : null}
            </CommonCard>
          </>
        ) : null}

        {phase === 'result' && result ? (
          <>
            <CommonCard>
              <div style={{ fontSize: 14, fontWeight: 700 }}>{t('结果汇总')}</div>
              {result.kind === 'batch' ? (
                <>
                  <div style={{ fontSize: 12.5, lineHeight: 1.55 }}>
                    {result.action === 'refresh'
                      ? t('刷新 Token 完成：成功 {ok} 个，跳过 {skip} 个，失败 {fail} 个', {
                          ok: result.summary.ok,
                          skip: result.summary.skipped.length,
                          fail: result.summary.failed.length,
                        })
                      : t('{verb}完成：成功 {ok} 个，未变更 {unchanged} 个，跳过 {skip} 个，失败 {fail} 个', {
                          verb: result.verb,
                          ok: result.summary.ok,
                          unchanged: result.summary.unchanged,
                          skip: result.summary.skipped.length,
                          fail: result.summary.failed.length,
                        })}
                  </div>
                  <div className='fc-batch-summary-grid'>
                    <StatTile label={t('成功')} value={result.summary.ok} tone='success' />
                    <StatTile label={t('未变更')} value={result.summary.unchanged} tone='neutral' />
                    <StatTile label={t('跳过')} value={result.summary.skipped.length} tone='warning' />
                    <StatTile label={t('失败')} value={result.summary.failed.length} tone='danger' />
                  </div>
                  {result.summary.skipped.length ? (
                    <div
                      className='fc-inner-block'
                      style={{ fontSize: 12, lineHeight: 1.55, color: 'var(--fc-warning)' }}
                    >
                      <div style={{ fontWeight: 700 }}>
                        {t('跳过 {count} 个：', { count: result.summary.skipped.length })}
                      </div>
                      {result.summary.skipped.map((item, index) => (
                        <div key={`${item.id || index}-skip`} style={{ wordBreak: 'break-word' }}>
                          {resultItemLabel(item)}（{item.reason || ''}）
                        </div>
                      ))}
                    </div>
                  ) : null}
                  {result.summary.failed.length ? (
                    <div
                      className='fc-inner-block'
                      style={{ fontSize: 12, lineHeight: 1.55, color: 'var(--fc-danger)' }}
                    >
                      <div style={{ fontWeight: 700 }}>
                        {t('失败 {count} 个：', { count: result.summary.failed.length })}
                      </div>
                      {result.summary.failed.map((item, index) => (
                        <div key={`${item.id || index}-fail`} style={{ wordBreak: 'break-word' }}>
                          {resultItemLabel(item)}（{item.error || ''}）
                        </div>
                      ))}
                    </div>
                  ) : null}
                </>
              ) : (
                <>
                  {isWarmupRunning(result.detail) ? (
                    <div role='status' style={{ fontSize: 12.5, lineHeight: 1.55 }}>
                      <div>
                        {t('预热进行中：已处理 {completed}/{total} 项', {
                          completed:
                            Number(result.detail.refreshed || 0)
                            + Number(result.detail.skipped || 0)
                            + Number(result.detail.failed || 0),
                          total: Number(result.detail.total || 0),
                        })}
                      </div>
                      <div
                        style={{
                          marginTop: 6,
                          height: 6,
                          borderRadius: 999,
                          background: 'var(--fc-inset)',
                          overflow: 'hidden',
                        }}
                      >
                        <div
                          style={{
                            width: `${
                              result.detail.total
                                ? Math.round(
                                    ((Number(result.detail.refreshed || 0)
                                      + Number(result.detail.skipped || 0)
                                      + Number(result.detail.failed || 0))
                                      / result.detail.total)
                                      * 100,
                                  )
                                : 0
                            }%`,
                            height: '100%',
                            background: 'var(--fc-primary)',
                          }}
                        />
                      </div>
                    </div>
                  ) : (
                    <div style={{ fontSize: 12.5, lineHeight: 1.55 }}>
                      {t('{label}完成：成功 {ok} 项，跳过 {skip}，失败 {fail}', {
                        label: result.verb,
                        ok: result.detail.refreshed,
                        skip: result.detail.skipped,
                        fail: result.detail.failed,
                      })}
                      {result.detail.error ? (
                        <div style={{ color: 'var(--fc-danger)', marginTop: 4 }}>
                          {result.detail.error}
                        </div>
                      ) : null}
                    </div>
                  )}
                  <div className='fc-batch-summary-grid'>
                    <StatTile label={t('成功')} value={Number(result.detail.refreshed || 0)} tone='success' />
                    <StatTile label={t('跳过')} value={Number(result.detail.skipped || 0)} tone='warning' />
                    <StatTile label={t('失败')} value={Number(result.detail.failed || 0)} tone='danger' />
                    <StatTile label={t('总计')} value={Number(result.detail.total || 0)} tone='neutral' />
                  </div>
                  {failedWarmupItems.length ? (
                    <div
                      className='fc-inner-block'
                      style={{ fontSize: 12, lineHeight: 1.55, color: 'var(--fc-danger)' }}
                    >
                      <div style={{ fontWeight: 700 }}>
                        {t('失败 {count} 个：', { count: failedWarmupItems.length })}
                      </div>
                      {failedWarmupItems.map(item => (
                        <div key={item.id} style={{ wordBreak: 'break-word' }}>
                          {item.accountName || item.accountId || ''}
                          {item.warmupGroup ? ` · ${item.warmupGroup}` : ''}
                          {item.message ? `（${item.message}）` : ''}
                        </div>
                      ))}
                    </div>
                  ) : null}
                </>
              )}
            </CommonCard>
          </>
        ) : null}
      </BottomSheet>
      <PickerSheet
        open={Boolean(modelPicker)}
        title={modelPicker?.title || t('选择模型')}
        options={modelPickerOptions}
        value={modelPicker?.value || ''}
        onSelect={value => {
          if (!modelPicker) return
          const providerId = modelPicker.providerId
          const groupId = modelPicker.groupId
          setWarmupDraft(prev => ({
            ...prev,
            targets: {
              ...prev.targets,
              [providerId]: { ...(prev.targets[providerId] || {}), [groupId]: value },
            },
          }))
        }}
        onClose={() => setModelPicker(MODEL_PICKER_NONE)}
      />
    </>
  )
}
