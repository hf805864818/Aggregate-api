import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  fetchMaintenanceOverview,
  retryMaintenanceRecord,
  runMaintenanceTask,
  type MaintenanceOverview,
  type MaintenanceQuery,
  type MaintenanceRun,
  type MaintenanceTask,
  type MaintenanceTaskId,
} from '../core/maintenance-api'
import {
  DEFAULT_MAINTENANCE_QUERY,
  MAINTENANCE_TASK_IDS,
  clampOffset,
  hasRunningMaintenance,
  isMaintenanceTaskFailed,
  pageCountOfTotal,
  pageOfOffset,
} from '../core/maintenance-model'
import { t } from '../core/i18n'
import { store } from '../core/store'
import {
  BottomSheet,
  CommonCard,
  CommonScaffold,
  EmptyBlock,
  RecordCard,
  SearchField,
  SectionHeader,
  TonalChip,
  TonalIconButton,
} from '../ui/components'
import { PickerSheet, PickerTrigger } from '../ui/pickers'
import { MaintenanceDetailSheet } from './maintenance-detail-sheet'
import { MaintenanceManualSheet } from './maintenance-manual-sheet'
import { MaintenanceSettingsSheet } from './maintenance-settings-sheet'
import { MaintenanceWarmupSheet } from './maintenance-warmup-sheet'
import {
  formatDurationText,
  formatShortStamp,
  maintenanceActionLabel,
  maintenanceDescription,
  maintenanceLabel,
  maintenanceMessage,
  maintenanceSourceLabel,
  maintenanceStatusLabel,
  maintenanceStatusTone,
} from './maintenance-labels'

type PickerKind = 'task' | 'status' | 'source'

function taskScheduleSummary(task: MaintenanceTask): string {
  if (task.id === 'accountWarmup') {
    if (!task.enabled) return task.scheduleSummary || t('自动预热已关闭')
    const base = task.scheduleSummary || t('自动预热已开启')
    return task.nextRunAt ? `${base} · ${t('下次：{time}', { time: formatShortStamp(task.nextRunAt) })}` : base
  }
  const follow = task.id === 'pluginCatalogCheck' && task.checkMode === 'follow'
  if (!task.enabled) return follow ? t('跟随软件（已关闭）') : t('自动维护已关闭')
  const cooling = Boolean(task.retryAt && task.retryAt > Date.now())
  return [
    follow ? t('跟随软件') : '',
    t('每 {n} 分钟', { n: task.interval }),
    cooling
      ? t('冷却至 {time}', { time: formatShortStamp(task.retryAt) })
      : t('下次：{time}', { time: formatShortStamp(task.nextRunAt) }),
  ].filter(Boolean).join(' · ')
}

function runCountsText(run: MaintenanceRun): string {
  if (run.status === 'running' || run.status === 'interrupted') return '—'
  return [
    `${t('成功')} ${run.refreshed}`,
    `${t('跳过')} ${run.skipped}`,
    run.failed > 0 ? `${t('失败')} ${run.failed}` : '',
  ].filter(Boolean).join(' · ')
}

export function MaintenanceView({ onBack }: { onBack: () => void }) {
  const [overview, setOverview] = useState<MaintenanceOverview | null>(null)
  const [query, setQuery] = useState<MaintenanceQuery>({ ...DEFAULT_MAINTENANCE_QUERY })
  const [search, setSearch] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [actionError, setActionError] = useState('')
  const [busy, setBusy] = useState<MaintenanceTaskId | ''>('')
  const [confirmTask, setConfirmTask] = useState<MaintenanceTask | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [warmupOpen, setWarmupOpen] = useState(false)
  const [manualOpen, setManualOpen] = useState(false)
  const [detailId, setDetailId] = useState('')
  const [pickerKind, setPickerKind] = useState<PickerKind | null>(null)

  const mounted = useRef(true)
  const sequence = useRef(0)
  const operation = useRef(false)
  const hasOverview = useRef(false)
  hasOverview.current = Boolean(overview)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      sequence.current += 1
    }
  }, [])

  const load = useCallback(async (quiet = false) => {
    const ticket = ++sequence.current
    if (!quiet) setLoading(true)
    try {
      const data = await fetchMaintenanceOverview(query)
      if (!mounted.current || ticket !== sequence.current) return
      setOverview(data)
      setError('')
    } catch (failure) {
      if (!mounted.current || ticket !== sequence.current) return
      const message = maintenanceMessage(failure instanceof Error ? failure.message : String(failure))
      if (hasOverview.current) {
        if (!quiet) setActionError(message)
      } else {
        setError(message)
      }
    } finally {
      if (mounted.current && ticket === sequence.current) setLoading(false)
    }
  }, [query])

  useEffect(() => {
    setLoading(true)
    void load()
    const timer = window.setInterval(() => {
      if (!document.hidden) void load(true)
    }, 20_000)
    const visibility = () => {
      if (!document.hidden) void load(true)
    }
    document.addEventListener('visibilitychange', visibility)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [load])

  const running = hasRunningMaintenance(overview)
  useEffect(() => {
    if (!running) return
    const timer = window.setInterval(() => {
      if (!document.hidden) void load(true)
    }, 2000)
    return () => window.clearInterval(timer)
  }, [running, load])

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setQuery(prev => (prev.keyword === search.trim() ? prev : { ...prev, keyword: search.trim(), offset: 0 }))
    }, 300)
    return () => window.clearTimeout(timer)
  }, [search])

  const total = overview?.records.total ?? 0
  useEffect(() => {
    if (!overview || loading) return
    const safe = clampOffset(query.offset, overview.records.total, query.limit)
    if (safe !== query.offset) setQuery(prev => ({ ...prev, offset: safe }))
  }, [overview, loading, query.offset, query.limit])

  const execute = async (taskId: MaintenanceTaskId, retryId?: string, itemId?: string) => {
    if (operation.current) return
    operation.current = true
    setBusy(taskId)
    setActionError('')
    try {
      const detail = retryId
        ? await retryMaintenanceRecord(retryId, itemId)
        : await runMaintenanceTask(taskId)
      if (!mounted.current) return
      setDetailId(detail.id)
      const failed = detail.failed > 0 || detail.metadata?.status === 'failed'
      const nextQuery: MaintenanceQuery = { ...DEFAULT_MAINTENANCE_QUERY, taskId: query.taskId }
      setQuery(nextQuery)
      setSearch('')
      if (detail.status === 'running') {
        store.toast(t('维护已开始，结果会自动更新，可离开此页'), 'info')
      } else if (failed) {
        store.toast(t('维护已结束，有失败项，请查看明细'), 'danger')
      } else {
        store.toast(t('维护已完成，结果已保存'), 'success')
      }
      await load(true)
    } catch (failure) {
      if (!mounted.current) return
      const raw = failure instanceof Error ? failure.message : String(failure)
      const message = maintenanceMessage(raw)
      const busyNotice = raw === '任务正在执行中，请稍候'
        || raw === '刚刚已执行，请稍后重试'
        || raw.startsWith('请求处于冷却期')
      store.toast(message, busyNotice ? 'info' : 'danger')
      await load(true)
    } finally {
      operation.current = false
      if (mounted.current) setBusy('')
    }
  }

  const showLatest = (taskId: MaintenanceTaskId) => {
    const latest = overview?.latest[taskId]
    if (!latest) return
    setQuery(prev => ({ ...prev, taskId, source: '', status: '', keyword: '', offset: 0 }))
    setSearch('')
    setDetailId(latest.id)
  }

  const changeQuery = (patch: Partial<MaintenanceQuery>) => {
    setQuery(prev => ({ ...prev, ...patch, offset: 0 }))
  }

  const retryFromDetail = (runId: string, itemId?: string) => {
    const run = overview?.records.items.find(item => item.id === runId)
    const taskId = run?.taskId || (query.taskId as MaintenanceTaskId) || 'credentialMaintenance'
    void execute(taskId, runId, itemId)
  }

  const failedCount = useMemo(() => {
    if (!overview) return 0
    return overview.tasks.filter(task => isMaintenanceTaskFailed(task, overview.latest[task.id], busy)).length
  }, [overview, busy])

  const taskOptions = [
    { value: '', label: t('全部维护项') },
    ...MAINTENANCE_TASK_IDS.map(id => ({ value: id, label: maintenanceLabel(id) })),
  ]
  const statusOptions = [
    { value: '', label: t('全部结果') },
    { value: 'failed', label: t('有失败项') },
    { value: 'success', label: t('无失败项') },
  ]
  const sourceOptions = [
    { value: '', label: t('全部触发方式') },
    { value: 'automatic', label: t('自动触发') },
    { value: 'manual', label: t('手动触发') },
  ]
  const taskFilterLabel = taskOptions.find(option => option.value === query.taskId)?.label || t('全部维护项')
  const statusFilterLabel = statusOptions.find(option => option.value === query.status)?.label || t('全部结果')
  const sourceFilterLabel = sourceOptions.find(option => option.value === query.source)?.label || t('全部触发方式')
  const page = pageOfOffset(query.offset, query.limit)
  const pages = pageCountOfTotal(total, query.limit)
  const runs = overview?.records.items || []
  const filtered = Boolean(query.taskId || query.source || query.status || query.keyword)

  return (
    <CommonScaffold
      title={t('自动维护')}
      onBack={onBack}
      actions={
        <>
          <TonalIconButton icon='refresh' title={t('刷新记录')} disabled={loading} onClick={() => void load()} />
          <TonalIconButton
            icon='settings'
            title={t('维护设置')}
            disabled={!overview?.tasks.length}
            onClick={() => setSettingsOpen(true)}
          />
        </>
      }
    >
      <div style={{ fontSize: 12.5, color: 'var(--fc-text-muted)', padding: '0 4px' }}>
        {t('查看凭证、账号预热、模型目录、软件与插件更新的每次维护结果，失败和跳过都有原因')}
      </div>

      {error || actionError ? (
        <CommonCard>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <span style={{ fontSize: 12.5, color: 'var(--fc-danger)', flex: 1, minWidth: 0 }}>
              {actionError || error}
            </span>
            <div style={{ display: 'inline-flex', gap: 6, flexShrink: 0 }}>
              {error && !overview ? (
                <button type='button' className='fc-btn is-sm' disabled={loading} onClick={() => void load()}>
                  {t('重试')}
                </button>
              ) : null}
              <button
                type='button'
                className='fc-btn is-sm'
                onClick={() => { setError(''); setActionError('') }}
              >
                {t('关闭')}
              </button>
            </div>
          </div>
        </CommonCard>
      ) : null}

      {!overview && loading ? (
        <EmptyBlock icon='clock' title={t('正在读取维护记录…')} />
      ) : null}

      {overview ? (
        <>
          <SectionHeader
            title={t('维护项目')}
            trailing={
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                {failedCount > 0 ? <TonalChip tone='danger'>{t('{n} 项失败', { n: failedCount })}</TonalChip> : null}
                <button type='button' className='fc-btn is-sm is-tonal' onClick={() => setManualOpen(true)}>
                  {t('手动预热')}
                </button>
              </div>
            }
          />
          {overview.tasks.map(task => {
            const latest = overview.latest[task.id]
            const taskRunning = task.running || busy === task.id
            const failed = isMaintenanceTaskFailed(task, latest, busy)
            return (
              <CommonCard key={task.id}>
                <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 }}>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <span style={{ fontSize: 14.5, fontWeight: 700 }}>{maintenanceLabel(task.id)}</span>
                      <TonalChip tone={taskRunning ? 'primary' : latest ? maintenanceStatusTone(latest.status) : 'neutral'}>
                        {taskRunning ? t('执行中…') : latest ? maintenanceStatusLabel(latest.status) : t('暂无记录')}
                      </TonalChip>
                      {failed ? <TonalChip tone='danger'>{t('有失败项')}</TonalChip> : null}
                    </div>
                    <div style={{ fontSize: 11.5, color: 'var(--fc-text-muted)', marginTop: 2 }}>
                      {maintenanceDescription(task.id)}
                    </div>
                  </div>
                  <button
                    type='button'
                    className={`fc-btn is-sm ${failed ? 'is-primary' : 'is-tonal'}`}
                    disabled={Boolean(busy) || task.running}
                    onClick={() => setConfirmTask(task)}
                  >
                    {taskRunning ? t('执行中…') : maintenanceActionLabel(task.id)}
                  </button>
                </div>
                <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', marginTop: 8 }}>
                  {latest
                    ? `${runCountsText(latest)} · ${formatShortStamp(latest.startedAt)} · ${formatDurationText(latest.durationMs)}`
                    : task.lastResult
                      ? t('此前仅有汇总，尚无逐项记录')
                      : t('尚未执行维护')}
                </div>
                <div style={{ fontSize: 11.5, color: 'var(--fc-text-muted)', marginTop: 4 }}>
                  {taskScheduleSummary(task)}
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 10 }}>
                  {task.id === 'accountWarmup' ? (
                    <>
                      <button type='button' className='fc-btn is-sm' onClick={() => setWarmupOpen(true)}>
                        {t('预热配置')}
                      </button>
                      <button type='button' className='fc-btn is-sm' onClick={() => setManualOpen(true)}>
                        {t('手动预热')}
                      </button>
                    </>
                  ) : null}
                  <button
                    type='button'
                    className='fc-btn is-sm'
                    disabled={!latest}
                    onClick={() => showLatest(task.id)}
                  >
                    {t('查看结果')}
                  </button>
                </div>
              </CommonCard>
            )
          })}

          <SectionHeader
            title={t('执行记录')}
            trailing={filtered ? <TonalChip tone='primary'>{t('已筛选')}</TonalChip> : undefined}
          />
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 6 }}>
            <PickerTrigger valueLabel={taskFilterLabel} onClick={() => setPickerKind('task')} />
            <PickerTrigger valueLabel={statusFilterLabel} onClick={() => setPickerKind('status')} />
            <PickerTrigger valueLabel={sourceFilterLabel} onClick={() => setPickerKind('source')} />
          </div>
          <SearchField
            value={search}
            onChange={setSearch}
            placeholder={t('搜索账号、提供商或插件')}
          />

          {runs.length === 0 ? (
            <EmptyBlock
              icon='clock'
              title={filtered ? t('没有符合筛选条件的维护记录') : t('暂无维护记录，首次执行后会自动保存')}
            />
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {runs.map(run => (
                <RecordCard key={run.id} onClick={() => setDetailId(run.id)}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', minWidth: 0 }}>
                      <span style={{ fontSize: 14, fontWeight: 700 }}>{maintenanceLabel(run.taskId)}</span>
                      {run.retryOf ? <TonalChip>{t('失败重试')}</TonalChip> : null}
                    </div>
                    <TonalChip tone={maintenanceStatusTone(run.status)}>
                      {maintenanceStatusLabel(run.status)}
                    </TonalChip>
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--fc-text-muted)', marginTop: 4 }}>
                    {formatShortStamp(run.startedAt)} · {maintenanceSourceLabel(run.source)} · {formatDurationText(run.durationMs)}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 8 }}>
                    <span style={{ fontSize: 12.5, color: run.failed > 0 ? 'var(--fc-danger)' : 'var(--fc-text-secondary)' }}>
                      {runCountsText(run)}
                    </span>
                    <span style={{ fontSize: 12.5, color: 'var(--fc-primary)', fontWeight: 600 }}>
                      {t('查看明细')} ›
                    </span>
                  </div>
                </RecordCard>
              ))}
            </div>
          )}

          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: '4px 4px 8px' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>{t('共 {n} 次执行', { n: total })}</span>
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <button
                  type='button'
                  className='fc-btn is-sm'
                  disabled={loading || page <= 1}
                  onClick={() => setQuery(prev => ({
                    ...prev,
                    offset: clampOffset(prev.offset - prev.limit, total, prev.limit),
                  }))}
                >
                  {t('上一页')}
                </button>
                <span style={{ fontSize: 12 }}>{page}/{pages}</span>
                <button
                  type='button'
                  className='fc-btn is-sm'
                  disabled={loading || page >= pages}
                  onClick={() => setQuery(prev => ({
                    ...prev,
                    offset: clampOffset(prev.offset + prev.limit, total, prev.limit),
                  }))}
                >
                  {t('下一页')}
                </button>
              </div>
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
              {t('维护记录保留 {days} 天，最多 {count} 次；仅保存结果，不保存密钥或令牌。', {
                days: overview.retentionDays,
                count: overview.maxRecords,
              })}
            </div>
          </div>
        </>
      ) : null}

      <PickerSheet
        open={pickerKind === 'task'}
        title={t('维护类型')}
        value={query.taskId}
        options={taskOptions}
        searchable
        onSelect={value => { changeQuery({ taskId: value as MaintenanceQuery['taskId'] }); setPickerKind(null) }}
        onClose={() => setPickerKind(null)}
      />
      <PickerSheet
        open={pickerKind === 'status'}
        title={t('执行结果')}
        value={query.status}
        options={statusOptions}
        onSelect={value => { changeQuery({ status: value as MaintenanceQuery['status'] }); setPickerKind(null) }}
        onClose={() => setPickerKind(null)}
      />
      <PickerSheet
        open={pickerKind === 'source'}
        title={t('触发方式')}
        value={query.source}
        options={sourceOptions}
        onSelect={value => { changeQuery({ source: value as MaintenanceQuery['source'] }); setPickerKind(null) }}
        onClose={() => setPickerKind(null)}
      />

      {detailId ? (
        <MaintenanceDetailSheet
          key={detailId}
          runId={detailId}
          busy={Boolean(busy)}
          onClose={() => setDetailId('')}
          onReloadParent={() => void load(true)}
          onRetry={retryFromDetail}
        />
      ) : null}

      {confirmTask ? (
        <BottomSheet
          open
          title={t('立即执行维护')}
          onClose={() => setConfirmTask(null)}
          footer={
            <div style={{ display: 'flex', gap: 10, width: '100%' }}>
              <button type='button' className='fc-btn' style={{ flex: 1 }} onClick={() => setConfirmTask(null)}>
                {t('取消')}
              </button>
              <button
                type='button'
                className='fc-btn is-primary'
                style={{ flex: 1 }}
                onClick={() => {
                  const target = confirmTask
                  setConfirmTask(null)
                  void execute(target.id)
                }}
              >
                {t('确认执行')}
              </button>
            </div>
          }
        >
          <div style={{ fontSize: 13.5, color: 'var(--fc-text-secondary)', lineHeight: 1.6 }}>
            {t('将立即执行「{name}」并真实调用上游服务或下载，确认继续？', {
              name: maintenanceLabel(confirmTask.id),
            })}
          </div>
        </BottomSheet>
      ) : null}

      {settingsOpen && overview ? (
        <MaintenanceSettingsSheet
          tasks={overview.tasks}
          onClose={() => setSettingsOpen(false)}
          onSaved={() => void load(true)}
          onOpenWarmup={() => setWarmupOpen(true)}
        />
      ) : null}
      {warmupOpen ? (
        <MaintenanceWarmupSheet
          onClose={() => setWarmupOpen(false)}
          onSaved={() => {
            store.toast(t('账号预热配置已保存'), 'success')
            void load(true)
          }}
        />
      ) : null}
      {manualOpen ? (
        <MaintenanceManualSheet
          onClose={() => setManualOpen(false)}
          onSaved={() => {
            store.toast(t('手动预热已开始，结果会自动更新'), 'success')
            void load(true)
          }}
        />
      ) : null}
    </CommonScaffold>
  )
}
