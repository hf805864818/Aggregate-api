// S-124 / S-125：账号页「预热」入口 + 预热状态横幅 + 记录详情。
//
// 预热配置与判定沿用 N-02 抽出的 core/accounts-batch.ts（resolveWarmupOptions /
// buildWarmupPayload / isWarmupRunning），接口走 GET /api/maintenance/warmup/config 与
// POST /api/maintenance/warmup/manual，轮询 GET /api/maintenance/records/{id}。

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import {
  fetchMaintenanceRecord,
  fetchWarmupConfig,
  runManualWarmup,
} from '../core/api'
import {
  buildWarmupPayload,
  hasSelectedWarmupTargets,
  initialWarmupDraft,
  isWarmupRunning,
  resolveWarmupOptions,
  type BatchWarmupDraft,
} from '../core/accounts-batch'
import {
  dismissWarmupBanner,
  getWarmupBanner,
  setWarmupBanner,
  subscribeWarmupBanner,
  warmupBannerFromDetail,
  warmupBannerText,
  warmupBannerTone,
  warmupProgressOf,
} from '../core/accounts-warmup'
import { formatDateTime } from '../core/format'
import { t } from '../core/i18n'
import { store } from '../core/store'
import { BottomSheet, CommonCard, CommonSwitch, EmptyBlock, SegmentedControl } from '../ui/components'
import { GlyphIcon } from '../ui/icons'
import { PickerSheet } from '../ui/pickers'
import type {
  MaintenanceDetail,
  WarmupProviderOption,
  WarmupWindowTarget,
} from '../../../ui-shared/maintenance-types'

let warmupPollTimer: number | null = null

function stopWarmupPolling(): void {
  if (warmupPollTimer !== null) {
    window.clearInterval(warmupPollTimer)
    warmupPollTimer = null
  }
}

/** 轮询预热维护记录；结束后自动刷新余额（store.refresh 触发账号页重载用量快照）。 */
function startWarmupPolling(runId: string, label: string): void {
  stopWarmupPolling()
  const check = async () => {
    try {
      const detail = await fetchMaintenanceRecord(runId)
      setWarmupBanner(warmupBannerFromDetail(runId, label, detail))
      if (!isWarmupRunning(detail)) {
        stopWarmupPolling()
        void store.refresh(true)
      }
    } catch {
      /* 下次轮询重试 */
    }
  }
  warmupPollTimer = window.setInterval(() => {
    void check()
  }, 1800)
  void check()
}

function windowTargetLabel(target: WarmupWindowTarget): string {
  if (target === '5h') return t('5 小时')
  if (target === 'either') return t('任一')
  return t('每周')
}

function WarmupProgressCard({ compact = false }: { compact?: boolean }) {
  const banner = useSyncExternalStore(subscribeWarmupBanner, getWarmupBanner)
  if (!banner) return null
  const progress = warmupProgressOf(banner)
  const running = banner.status === 'running'
  return (
    <div className='fc-inner-block' style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div role='status' style={{ fontSize: 12.5, lineHeight: 1.55 }}>
        {warmupBannerText(banner)}
        {banner.error ? (
          <div style={{ color: 'var(--fc-danger)', marginTop: 4 }}>{banner.error}</div>
        ) : null}
      </div>
      {running ? (
        <>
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
                width: `${progress.percent}%`,
                height: '100%',
                background: 'var(--fc-primary)',
              }}
            />
          </div>
          <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
            {t('正在处理 {completed}/{total} 项', {
              completed: progress.completed,
              total: progress.total,
            })}
          </div>
        </>
      ) : compact ? null : (
        <div className='fc-batch-summary-grid'>
          {[
            { label: t('成功'), value: banner.refreshed, color: 'var(--fc-success, var(--fc-primary))' },
            { label: t('跳过'), value: banner.skipped, color: 'var(--fc-warning)' },
            { label: t('失败'), value: banner.failed, color: 'var(--fc-danger)' },
            { label: t('总计'), value: banner.total, color: 'var(--fc-text)' },
          ].map(item => (
            <div key={item.label} className='fc-batch-stat'>
              <div className='fc-batch-stat-value' style={{ color: item.color }}>{item.value}</div>
              <div className='fc-batch-stat-label'>{item.label}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

export function AccountsWarmupBanner({
  onOpenRecord,
}: {
  onOpenRecord: (runId: string) => void
}) {
  const banner = useSyncExternalStore(subscribeWarmupBanner, getWarmupBanner)
  if (!banner) return null
  const tone = warmupBannerTone(banner)
  const background = tone === 'running'
    ? 'var(--fc-primary-soft, var(--fc-block))'
    : tone === 'failed'
      ? 'var(--fc-danger-soft, var(--fc-block))'
      : 'var(--fc-success-soft, var(--fc-block))'
  return (
    <div
      role='status'
      className='fc-common-card'
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        padding: '10px 12px',
        background,
        borderColor: 'transparent',
      }}
    >
      <div style={{ minWidth: 0, flex: 1, fontSize: 12, lineHeight: 1.45 }}>
        {warmupBannerText(banner)}
      </div>
      <button
        type='button'
        className='fc-btn is-sm is-tonal'
        style={{ flex: 'none', height: 30, padding: '0 10px', fontSize: 11.5 }}
        onClick={() => onOpenRecord(banner.runId)}
      >
        {t('查看记录')}
      </button>
      {banner.status !== 'running' ? (
        <button
          type='button'
          className='fc-btn is-sm'
          style={{ flex: 'none', height: 30, padding: '0 10px', fontSize: 11.5 }}
          onClick={dismissWarmupBanner}
        >
          {t('关闭')}
        </button>
      ) : null}
    </div>
  )
}

export function AccountsWarmupSheet({
  open,
  accountIds,
  onClose,
  onFinished,
}: {
  open: boolean
  accountIds: string[]
  onClose: () => void
  onFinished?: () => void
}) {
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [providers, setProviders] = useState<WarmupProviderOption[]>([])
  const [draft, setDraft] = useState<BatchWarmupDraft>(() => initialWarmupDraft())
  const [submitting, setSubmitting] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  const [modelPicker, setModelPicker] = useState<{
    providerId: string
    groupId: string
    title: string
    value: string
  } | null>(null)
  const banner = useSyncExternalStore(subscribeWarmupBanner, getWarmupBanner)

  useEffect(() => {
    if (!open) return
    let alive = true
    setLoading(true)
    setError('')
    setSubmitted(false)
    setProviders([])
    setDraft(initialWarmupDraft())
    fetchWarmupConfig()
      .then(payload => {
        if (!alive) return
        const resolved = resolveWarmupOptions(payload, accountIds)
        setProviders(resolved.providers)
        setDraft(resolved.draft)
      })
      .catch(cause => {
        if (!alive) return
        const message = cause instanceof Error ? cause.message : ''
        setError(message ? t(message) : t('当前网关不支持账号预热，请先更新网关'))
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [open, accountIds.join('\u0000')])

  const modelPickerOptions = useMemo(() => {
    if (!modelPicker) return []
    const provider = providers.find(item => item.id === modelPicker.providerId)
    const group = provider?.groups?.find(item => item.id === modelPicker.groupId)
    const models = group?.models?.length
      ? group.models
      : group?.defaultModel
        ? [group.defaultModel]
        : []
    return models.map(model => ({ value: model, label: model }))
  }, [modelPicker, providers])

  const toggleGroup = (providerId: string, groupId: string, defaultModel: string, checked: boolean) => {
    setDraft(prev => {
      const providerTargets = { ...(prev.targets[providerId] || {}) }
      if (checked) providerTargets[groupId] = providerTargets[groupId] || defaultModel
      else delete providerTargets[groupId]
      const targets = { ...prev.targets, [providerId]: providerTargets }
      if (!Object.keys(providerTargets).length) delete targets[providerId]
      return { ...prev, targets }
    })
  }

  const handleStart = useCallback(async () => {
    if (submitting) return
    if (loading) {
      store.toast(t('正在读取可预热的配额分组…'), 'info')
      return
    }
    if (!hasSelectedWarmupTargets(draft)) {
      store.toast(t('请至少选择一个配额组'), 'danger')
      return
    }
    setSubmitting(true)
    try {
      const payload = buildWarmupPayload(accountIds, draft)
      const detail = await runManualWarmup(payload)
      const label = t('账号预热')
      setWarmupBanner(warmupBannerFromDetail(detail.id, label, detail))
      setSubmitted(true)
      if (isWarmupRunning(detail)) {
        store.toast(t('已开始预热，完成后会自动刷新余额'), 'success')
        startWarmupPolling(detail.id, label)
      } else {
        void store.refresh(true)
        onFinished?.()
      }
    } catch (cause) {
      store.toast(cause instanceof Error ? cause.message : t('预热启动失败'), 'danger')
    } finally {
      setSubmitting(false)
    }
  }, [submitting, loading, draft, accountIds, onFinished])

  const running = banner?.status === 'running'

  return (
    <BottomSheet
      open={open}
      title={t('账号预热')}
      onClose={() => {
        if (!submitting) onClose()
      }}
      footer={
        <div style={{ display: 'flex', gap: 10, width: '100%' }}>
          <button type='button' className='fc-btn' style={{ flex: 1 }} onClick={onClose}>
            {t('关闭')}
          </button>
          <button
            type='button'
            className='fc-btn is-primary'
            style={{ flex: 1 }}
            disabled={submitting || loading || Boolean(error) || !hasSelectedWarmupTargets(draft)}
            onClick={() => void handleStart()}
          >
            {submitting ? t('启动中…') : running ? t('再次开始预热') : t('开始预热')}
          </button>
        </div>
      }
    >
      {submitted ? (
        <CommonCard>
          <div style={{ fontSize: 13.5, fontWeight: 700 }}>{t('预热状态')}</div>
          <WarmupProgressCard />
        </CommonCard>
      ) : null}

      <CommonCard>
        <div style={{ fontSize: 13.5, fontWeight: 700 }}>{t('预热配额组与模型')}</div>
        <div style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)', lineHeight: 1.45 }}>
          {t('预热会向所选配额组发送一条最小请求，用于开启额度窗口计时。')}
        </div>
        {loading ? (
          <div style={{ fontSize: 12, color: 'var(--fc-text-tertiary)' }}>
            {t('正在读取可预热的配额分组…')}
          </div>
        ) : error ? (
          <div style={{ fontSize: 12, color: 'var(--fc-danger)' }}>{error}</div>
        ) : providers.length === 0 ? (
          <div style={{ fontSize: 12, color: 'var(--fc-text-tertiary)' }}>
            {t('所选账号没有可预热的配额分组')}
          </div>
        ) : (
          <>
            {providers.flatMap(provider =>
              (provider.groups || []).map(group => {
                const checked = Boolean(draft.targets[provider.id]?.[group.id])
                const currentModel = draft.targets[provider.id]?.[group.id]
                  || group.defaultModel
                  || group.models?.[0]
                  || ''
                const models = group.models?.length
                  ? group.models
                  : currentModel
                    ? [currentModel]
                    : []
                const label = providers.length > 1 ? `${provider.label} · ${group.name}` : group.name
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
                      onClick={() => toggleGroup(provider.id, group.id, currentModel, !checked)}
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
              value={draft.prompt}
              placeholder={t('你好')}
              onChange={event => setDraft(prev => ({ ...prev, prompt: event.target.value }))}
            />
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
              <div>
                <div style={{ fontSize: 12.5, fontWeight: 600 }}>
                  {t('仅预热满额（100%）未计时窗口')}
                </div>
                <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
                  {t('已在倒计时中的自动跳过')}
                </div>
              </div>
              <CommonSwitch
                checked={draft.onlyFullWindow}
                onChange={onlyFullWindow => setDraft(prev => ({ ...prev, onlyFullWindow }))}
              />
            </div>
            {draft.onlyFullWindow ? (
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
                  value={draft.windowTarget}
                  onChange={windowTarget => setDraft(prev => ({ ...prev, windowTarget }))}
                />
                <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.45 }}>
                  {t('按「{target}」窗口是否满额且尚未开始计时来判定需要预热', {
                    target: windowTargetLabel(draft.windowTarget),
                  })}
                </div>
              </div>
            ) : null}
          </>
        )}
      </CommonCard>

      <PickerSheet
        open={Boolean(modelPicker)}
        title={modelPicker?.title || t('选择模型')}
        options={modelPickerOptions}
        value={modelPicker?.value || ''}
        onSelect={value => {
          if (!modelPicker) return
          const { providerId, groupId } = modelPicker
          setDraft(prev => ({
            ...prev,
            targets: {
              ...prev.targets,
              [providerId]: { ...(prev.targets[providerId] || {}), [groupId]: value },
            },
          }))
        }}
        onClose={() => setModelPicker(null)}
      />
    </BottomSheet>
  )
}

/** 预热维护记录详情（横幅「查看记录」入口）。 */
export function WarmupRecordSheet({
  open,
  runId,
  onClose,
  onOpenScheduled,
}: {
  open: boolean
  runId: string
  onClose: () => void
  onOpenScheduled?: () => void
}) {
  const [detail, setDetail] = useState<MaintenanceDetail | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  const load = useCallback(async () => {
    if (!runId) return
    setLoading(true)
    try {
      const next = await fetchMaintenanceRecord(runId)
      setDetail(next)
      setError('')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('读取预热记录失败'))
    } finally {
      setLoading(false)
    }
  }, [runId])

  useEffect(() => {
    if (!open) return
    setDetail(null)
    setError('')
    void load()
  }, [open, load])

  const failedResults = (detail?.results || []).filter(item => item.status === 'failed')

  return (
    <BottomSheet
      open={open}
      title={t('预热记录')}
      onClose={onClose}
      footer={
        <div style={{ display: 'flex', gap: 10, width: '100%' }}>
          <button type='button' className='fc-btn' style={{ flex: 1 }} onClick={onClose}>
            {t('关闭')}
          </button>
          {onOpenScheduled ? (
            <button
              type='button'
              className='fc-btn is-tonal'
              style={{ flex: 1 }}
              onClick={() => {
                onOpenScheduled()
                onClose()
              }}
            >
              {t('前往定时任务')}
            </button>
          ) : null}
        </div>
      }
    >
      {loading && !detail ? (
        <EmptyBlock icon='clock' title={t('正在读取预热记录…')} />
      ) : error ? (
        <CommonCard>
          <div style={{ fontSize: 12.5, color: 'var(--fc-danger)' }}>{error}</div>
          <button type='button' className='fc-btn is-sm' onClick={() => void load()}>
            {t('重试')}
          </button>
        </CommonCard>
      ) : detail ? (
        <>
          <CommonCard>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <span style={{ fontSize: 13.5, fontWeight: 700 }}>{t('运行 {id}', { id: detail.id.slice(0, 12) })}</span>
              <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>
                {detail.status === 'running'
                  ? t('进行中')
                  : detail.status === 'completed'
                    ? t('已完成')
                    : detail.status === 'failed'
                      ? t('失败')
                      : detail.status || t('未知')}
              </span>
            </div>
            <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', lineHeight: 1.5 }}>
              {t('来源：{source}', { source: detail.source === 'manual' ? t('手动预热') : detail.source })}
              {detail.startedAt ? ` · ${formatDateTime(detail.startedAt)}` : ''}
            </div>
            <div className='fc-batch-summary-grid'>
              {[
                { label: t('成功'), value: Number(detail.refreshed || 0), color: 'var(--fc-success, var(--fc-primary))' },
                { label: t('跳过'), value: Number(detail.skipped || 0), color: 'var(--fc-warning)' },
                { label: t('失败'), value: Number(detail.failed || 0), color: 'var(--fc-danger)' },
                { label: t('总计'), value: Number(detail.total || 0), color: 'var(--fc-text)' },
              ].map(item => (
                <div key={item.label} className='fc-batch-stat'>
                  <div className='fc-batch-stat-value' style={{ color: item.color }}>{item.value}</div>
                  <div className='fc-batch-stat-label'>{item.label}</div>
                </div>
              ))}
            </div>
            {detail.error ? (
              <div style={{ fontSize: 12, color: 'var(--fc-danger)' }}>{detail.error}</div>
            ) : null}
            {detail.status === 'running' ? (
              <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>
                {t('预热仍在进行中，可关闭后从顶部横幅继续查看进度。')}
              </div>
            ) : null}
          </CommonCard>
          {failedResults.length > 0 ? (
            <CommonCard>
              <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--fc-danger)' }}>
                {t('失败 {count} 个：', { count: failedResults.length })}
              </div>
              {failedResults.map((item, index) => (
                <div key={`${item.id || index}`} style={{ fontSize: 12, lineHeight: 1.5, wordBreak: 'break-word' }}>
                  {item.accountName || item.accountId || item.providerLabel || item.provider || ''}
                  {item.warmupGroup ? ` · ${item.warmupGroup}` : ''}
                  {item.message ? `（${item.message}）` : ''}
                </div>
              ))}
            </CommonCard>
          ) : null}
        </>
      ) : null}
    </BottomSheet>
  )
}
