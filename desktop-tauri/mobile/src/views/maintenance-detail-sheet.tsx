import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  fetchMaintenanceDetail,
  type MaintenanceDetail,
  type MaintenanceItem,
  type MaintenanceResultStatus,
} from '../core/maintenance-api'
import {
  MAINTENANCE_DETAIL_PAGE_SIZE,
  canRetryMaintenance,
  countDetailStatuses,
  detailProviderOptions,
  filterDetailItems,
  paginateItems,
} from '../core/maintenance-model'
import { t } from '../core/i18n'
import {
  BottomSheet,
  CommonCard,
  EmptyBlock,
  SearchField,
  SegmentedControl,
  TonalChip,
} from '../ui/components'
import { PickerSheet, PickerTrigger } from '../ui/pickers'
import {
  formatDurationText,
  formatFullStamp,
  formatShortStamp,
  maintenanceChangeTitle,
  maintenanceItemChange,
  maintenanceItemMessage,
  maintenanceLabel,
  maintenanceMessage,
  maintenanceResultLabel,
  maintenanceResultTone,
  maintenanceScopeTitle,
  maintenanceSourceLabel,
  maintenanceStatusLabel,
  maintenanceStatusTone,
  maintenanceTargetTitle,
} from './maintenance-labels'

type DetailFilter = 'all' | MaintenanceResultStatus

export function MaintenanceDetailSheet({
  runId,
  busy,
  onClose,
  onReloadParent,
  onRetry,
}: {
  runId: string
  busy: boolean
  onClose: () => void
  onReloadParent?: () => void
  onRetry: (runId: string, itemId?: string) => void
}) {
  const [detail, setDetail] = useState<MaintenanceDetail | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [filter, setFilter] = useState<DetailFilter>('all')
  const [provider, setProvider] = useState('')
  const [page, setPage] = useState(1)
  const [search, setSearch] = useState('')
  const [selectedId, setSelectedId] = useState('')
  const [providerPickerOpen, setProviderPickerOpen] = useState(false)

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true)
    try {
      const next = await fetchMaintenanceDetail(runId)
      setDetail(next)
      setError('')
      if (!quiet && next.failed > 0 && filter === 'all' && selectedId === '') {
        // 首次打开有失败项时默认切到失败页签，与桌面端一致
        setFilter('failed')
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (!quiet) setLoading(false)
    }
  }, [runId])

  useEffect(() => {
    setDetail(null)
    setFilter('all')
    setProvider('')
    setPage(1)
    setSearch('')
    setSelectedId('')
    void load()
  }, [load])

  const running = detail?.status === 'running'
  useEffect(() => {
    if (!running) return
    const timer = window.setInterval(() => {
      if (!document.hidden) void load(true)
    }, 2000)
    return () => window.clearInterval(timer)
  }, [running, load])

  useEffect(() => {
    if (!detail || detail.status === 'running') return
    if (running === false) onReloadParent?.()
  }, [detail?.status])

  const providers = useMemo(() => detailProviderOptions(detail?.results || []), [detail?.results])
  const byProvider = useMemo(
    () => filterDetailItems(detail?.results || [], 'all', provider),
    [detail?.results, provider],
  )
  const counts = useMemo(() => countDetailStatuses(byProvider), [byProvider])
  const keyword = search.trim().toLowerCase()
  const filteredRows = useMemo(() => {
    const rows = filterDetailItems(detail?.results || [], filter, provider)
    if (!keyword) return rows
    return rows.filter(item => {
      const haystack = [
        item.providerLabel,
        item.provider,
        item.accountName,
        item.accountId,
        item.warmupGroup,
        item.warmupModel,
        item.message,
        maintenanceItemMessage(item, detail?.taskId || 'credentialMaintenance'),
      ].filter(Boolean).join(' ').toLowerCase()
      return haystack.includes(keyword)
    })
  }, [detail?.results, filter, provider, keyword, detail?.taskId])
  const paged = useMemo(
    () => paginateItems(filteredRows, page, MAINTENANCE_DETAIL_PAGE_SIZE),
    [filteredRows, page],
  )
  const stalled = !detail || detail.status === 'running' || detail.status === 'interrupted'
  const emptyText = detail?.status === 'running'
    ? t('维护正在执行，完成后会显示逐项结果')
    : detail?.status === 'interrupted'
      ? t('该次执行未完成，没有完整明细')
      : t('本轮没有符合条件的项目')
  const providerLabel = providers.find(item => item.value === provider)?.label || t('全部项目')
  const selectedItem: MaintenanceItem | undefined = detail?.results.find(item => item.id === selectedId)

  return (
    <BottomSheet
      open
      title={detail
        ? `${maintenanceLabel(detail.taskId)} · ${formatShortStamp(detail.startedAt)}`
        : t('执行明细')}
      onClose={onClose}
      footer={
        <div style={{ display: 'flex', gap: 10, width: '100%' }}>
          {canRetryMaintenance(detail) ? (
            <button
              type='button'
              className='fc-btn is-tonal'
              style={{ flex: 1 }}
              disabled={busy}
              onClick={() => detail && onRetry(detail.id)}
            >
              {t('仅重试失败项')}
            </button>
          ) : null}
          <button type='button' className='fc-btn' style={{ flex: 1 }} onClick={onClose}>
            {t('关闭')}
          </button>
        </div>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ fontSize: 12.5, color: 'var(--fc-text-muted)' }}>
          {detail
            ? [
                stalled ? '' : t('本轮共 {n} 项', { n: detail.total }),
                maintenanceSourceLabel(detail.source),
                detail.durationMs != null ? formatDurationText(detail.durationMs) : '',
              ].filter(Boolean).join(' · ')
            : t('正在读取维护记录…')}
        </div>

        {error ? (
          <CommonCard>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <span style={{ fontSize: 12.5, color: 'var(--fc-danger)' }}>{maintenanceMessage(error)}</span>
              <button type='button' className='fc-btn is-sm' onClick={() => void load()}>
                {t('重新加载')}
              </button>
            </div>
          </CommonCard>
        ) : null}

        {loading && !detail ? (
          <EmptyBlock icon='clock' title={t('正在读取维护记录…')} />
        ) : null}

        {detail ? (
          <>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <TonalChip tone={maintenanceStatusTone(detail.status)}>
                {maintenanceStatusLabel(detail.status)}
              </TonalChip>
              <TonalChip>{t('成功')} {detail.refreshed}</TonalChip>
              <TonalChip>{t('跳过')} {detail.skipped}</TonalChip>
              <TonalChip tone={detail.failed ? 'danger' : 'neutral'}>{t('失败')} {detail.failed}</TonalChip>
              <button
                type='button'
                className='fc-btn is-sm'
                disabled={loading}
                onClick={() => void load()}
                style={{ marginLeft: 'auto' }}
              >
                {loading ? t('加载中…') : t('重新加载')}
              </button>
            </div>

            {detail.error ? (
              <CommonCard>
                <div style={{ fontSize: 12.5, color: 'var(--fc-warning, var(--fc-danger))' }}>
                  {maintenanceMessage(detail.error)}
                </div>
              </CommonCard>
            ) : null}

            <SegmentedControl<DetailFilter>
              value={filter}
              onChange={next => { setFilter(next); setPage(1); setSelectedId('') }}
              options={[
                { id: 'all', label: `${t('全部')} ${counts.all}` },
                { id: 'failed', label: `${t('失败')} ${counts.failed}` },
                { id: 'refreshed', label: `${t('成功')} ${counts.refreshed}` },
                { id: 'skipped', label: `${t('跳过')} ${counts.skipped}` },
              ]}
            />

            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <SearchField value={search} onChange={value => { setSearch(value); setPage(1) }} placeholder={t('搜索提供商、账号、项目或原因…')} />
              </div>
              {providers.length > 1 ? (
                <div style={{ width: 132, flexShrink: 0 }}>
                  <PickerTrigger
                    valueLabel={providerLabel}
                    ariaLabel={maintenanceTargetTitle(detail.taskId)}
                    onClick={() => setProviderPickerOpen(true)}
                  />
                </div>
              ) : null}
            </div>

            {paged.items.length === 0 ? (
              <EmptyBlock icon='clock' title={emptyText} />
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {paged.items.map(item => {
                  const expanded = selectedId === item.id
                  const change = maintenanceItemChange(item, detail.taskId)
                  return (
                    <div key={item.id} className='fc-inner-block' style={{ padding: '10px 12px' }}>
                      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8 }}>
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <span style={{ fontSize: 13.5, fontWeight: 700 }}>{item.providerLabel || item.provider || '—'}</span>
                            <TonalChip tone={maintenanceResultTone(item.status)}>{maintenanceResultLabel(item.status)}</TonalChip>
                            {item.fixed ? <TonalChip>{t('固定模型清单')}</TonalChip> : null}
                          </div>
                          <div style={{ fontSize: 12, color: 'var(--fc-text-muted)', marginTop: 3 }}>
                            {item.accountName || item.accountId || t('未使用账号')}
                            {item.warmupGroup || item.warmupModel
                              ? ` · ${[item.warmupGroup === 'default' ? t('默认配额') : item.warmupGroup, item.warmupModel].filter(Boolean).join(' · ')}`
                              : ''}
                          </div>
                        </div>
                        <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)', flexShrink: 0 }}>{change}</span>
                      </div>
                      <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)', marginTop: 6, whiteSpace: 'pre-wrap' }}>
                        {maintenanceItemMessage(item, detail.taskId)}
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8 }}>
                        <button
                          type='button'
                          className='fc-btn is-sm'
                          onClick={() => setSelectedId(expanded ? '' : item.id)}
                        >
                          {expanded ? t('收起') : item.status === 'failed' ? t('查看原因') : t('查看详情')}
                        </button>
                        {item.status === 'failed' && !stalled ? (
                          <button
                            type='button'
                            className='fc-btn is-sm is-tonal'
                            disabled={busy}
                            onClick={() => onRetry(detail.id, item.id)}
                          >
                            {t('仅重试这一项')}
                          </button>
                        ) : null}
                      </div>
                      {expanded ? (
                        <div style={{ marginTop: 8, borderTop: '1px solid var(--fc-divider)', paddingTop: 8, display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6, fontSize: 11.5 }}>
                          <div>
                            <div style={{ color: 'var(--fc-text-muted)' }}>{t('执行时间')}</div>
                            <div>{formatFullStamp(detail.startedAt)}</div>
                          </div>
                          <div>
                            <div style={{ color: 'var(--fc-text-muted)' }}>{t('触发方式')}</div>
                            <div>{maintenanceSourceLabel(detail.source)}</div>
                          </div>
                          <div>
                            <div style={{ color: 'var(--fc-text-muted)' }}>{maintenanceScopeTitle(detail.taskId)}</div>
                            <div>{item.accountName || item.accountId || (detail.taskId === 'credentialMaintenance' || detail.taskId === 'modelRefresh' ? t('未使用账号') : '—')}</div>
                          </div>
                          <div>
                            <div style={{ color: 'var(--fc-text-muted)' }}>{t('耗时')}</div>
                            <div>{formatDurationText(item.durationMs)}</div>
                          </div>
                          {detail.taskId === 'credentialMaintenance' ? (
                            <>
                              <div>
                                <div style={{ color: 'var(--fc-text-muted)' }}>{t('刷新前有效期')}</div>
                                <div>{formatFullStamp(item.expiresBefore)}</div>
                              </div>
                              <div>
                                <div style={{ color: 'var(--fc-text-muted)' }}>{t('刷新后有效期')}</div>
                                <div>{formatFullStamp(item.expiresAfter)}</div>
                              </div>
                            </>
                          ) : null}
                          {detail.taskId === 'modelRefresh' ? (
                            <div>
                              <div style={{ color: 'var(--fc-text-muted)' }}>{t('目录最近更新时间')}</div>
                              <div>{formatFullStamp(item.refreshedAt)}</div>
                            </div>
                          ) : null}
                          {item.latestVersion ? (
                            <div>
                              <div style={{ color: 'var(--fc-text-muted)' }}>{t('最新版本')}</div>
                              <div className='fc-mono'>{item.latestVersion}</div>
                            </div>
                          ) : null}
                          {item.retryAt ? (
                            <div>
                              <div style={{ color: 'var(--fc-text-muted)' }}>{t('建议重试时间')}</div>
                              <div>{formatFullStamp(item.retryAt)}</div>
                            </div>
                          ) : null}
                          <div style={{ gridColumn: '1 / -1', color: 'var(--fc-text-muted)' }}>
                            {t('仅记录状态与结果，不展示密钥或令牌。')}
                          </div>
                        </div>
                      ) : null}
                    </div>
                  )
                })}
              </div>
            )}

            {detail.metadata ? (
              <CommonCard>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 12 }}>
                  <span style={{ fontWeight: 600 }}>
                    {detail.taskId === 'pluginCatalogCheck' ? t('官网社区插件目录') : `${t('模型基础信息')} · models.dev`}
                  </span>
                  <TonalChip tone={maintenanceResultTone(detail.metadata.status)}>
                    {maintenanceResultLabel(detail.metadata.status)}
                  </TonalChip>
                  <span style={{ color: 'var(--fc-text-secondary)' }}>
                    {detail.taskId === 'modelRefresh' && detail.metadata.status === 'refreshed'
                      ? t('已更新 {n} 条', { n: detail.metadata.count ?? 0 })
                      : maintenanceItemMessage(detail.metadata, detail.taskId)}
                  </span>
                </div>
              </CommonCard>
            ) : null}

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <span style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
                {t('重试生成新记录，不覆盖本次结果')}
              </span>
              {paged.pageCount > 1 ? (
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <button
                    type='button'
                    className='fc-btn is-sm'
                    disabled={paged.page <= 1}
                    onClick={() => setPage(page => Math.max(1, page - 1))}
                  >
                    {t('上一页')}
                  </button>
                  <span style={{ fontSize: 12 }}>{paged.page}/{paged.pageCount}</span>
                  <button
                    type='button'
                    className='fc-btn is-sm'
                    disabled={paged.page >= paged.pageCount}
                    onClick={() => setPage(page => Math.min(paged.pageCount, page + 1))}
                  >
                    {t('下一页')}
                  </button>
                </div>
              ) : null}
            </div>
          </>
        ) : null}
      </div>

      <PickerSheet
        open={providerPickerOpen}
        title={maintenanceTargetTitle(detail?.taskId)}
        value={provider}
        options={[{ value: '', label: t('全部项目') }, ...providers]}
        onSelect={value => { setProvider(value); setPage(1); setSelectedId('') }}
        onClose={() => setProviderPickerOpen(false)}
      />
      {selectedItem ? null : null}
    </BottomSheet>
  )
}
