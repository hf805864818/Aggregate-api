import { useEffect, useMemo, useRef, useState } from 'react'
import {
  clearRequestsWithQuery,
  compactRequestsDb,
  fetchClearPreview,
  fetchDebugTraffic,
  fetchRequestDetail,
  fetchRequestFilters,
  fetchRequestRaw,
  fetchRequestsQuery,
  terminateRequest,
  type RequestAttemptDetail,
  type RequestFilterOptions,
  type RequestRow,
} from '../core/api'
import {
  copyText,
  formatCompact,
  formatDateTime,
  formatDuration,
  providerDisplayName,
} from '../core/format'
import { t } from '../core/i18n'
import { formatCost, pricingSourceLabel, syncPricingDisplay, usePricingDisplay } from '../core/pricing'
import {
  ALL_CLIENTS,
  DEFAULT_REQUEST_FILTERS,
  REQUEST_PAGE_SIZES,
  UNKNOWN_CLIENT,
  activeSourceFilterCount,
  applyStatusTab,
  buildClearRequestQuery,
  buildRequestFilterParams,
  buildRequestListParams,
  clientFilterValue,
  defaultCustomDates,
  debugTrafficSegments,
  formatByteSize,
  formatDurationExact,
  formatTokenCount,
  hasActiveSourceFilters,
  hasDebugTraffic,
  hasRawBodies,
  isNotFoundError,
  isRequestOk,
  isRequestRunning,
  normalizeClearPreview,
  normalizeDebugTraffic,
  normalizeRawBodies,
  normalizeRequestSummary,
  phaseElapsedMsOf,
  phaseElapsedText,
  phaseLabelOf,
  phaseOf,
  phaseTimelineOf,
  phaseTitleOf,
  readSavedCustomDates,
  readSavedPageSize,
  readSavedRange,
  measureRequestSpeed,
  resolveStreamState,
  requestEventOptions,
  requestOriginOptions,
  requestRangeOptions,
  requestStatusOptions,
  requestStreamOptions,
  saveCustomDates,
  savePageSize,
  saveRange,
  splitSafeRanges,
  statusTabOf,
  timingWaterfallOf,
  updateCustomDates,
  utf8ByteLength,
  withPhaseDrift,
  type ClearPreview,
  type RawBodies,
  type RawPaneDebug,
  type RequestCustomDates,
  type RequestFilterState,
  type RequestFilters,
  type RequestRange,
  type RequestStatusTab,
  type RequestSummary,
  type TimingWaterfall,
} from '../core/request-enhance'
import { store } from '../core/store'
import {
  BottomSheet,
  CommonSwitch,
  ConnectedButtonGroup,
  EmptyBlock,
  RecordCard,
  SectionHeader,
  SegmentedControl,
  TonalChip,
} from '../ui/components'
import { GlyphIcon, type IconName } from '../ui/icons'
import { PickerSheet, PickerTrigger, type PickerOption } from '../ui/pickers'
import { describeRequestProtocol } from '../../../ui-shared/request-protocol'

type ModalPickerKind = 'client' | 'provider' | 'model' | 'apiKey'

type RawLoadState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'gone' }
  | { status: 'error'; message: string; retryable: boolean }
  | { status: 'ready'; body: RawBodies }

type DebugLoadState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'gone' }
  | { status: 'error'; message: string; retryable: boolean }
  | { status: 'ready'; data: RawPaneDebug }

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function CopyButton({ text, label }: { text: string; label?: string }) {
  return (
    <button
      type='button'
      className='fc-btn is-sm is-pill'
      disabled={!text}
      onClick={() => {
        void copyText(text).then(ok => {
          store.toast(ok ? t('已复制') : t('复制失败，请手动选择复制'), ok ? 'success' : 'danger')
        })
      }}
    >
      {label || t('复制')}
    </button>
  )
}

function FieldLabel({ children }: { children: React.ReactNode }) {
  return <div className='reqm-label' style={{ marginBottom: 4 }}>{children}</div>
}

function PagedTextBlock({
  text,
  label,
  defaultCollapsed = false,
}: {
  text: string
  label: string
  defaultCollapsed?: boolean
}) {
  const [expanded, setExpanded] = useState(!defaultCollapsed)
  const [page, setPage] = useState(0)
  useEffect(() => {
    setExpanded(!defaultCollapsed)
    setPage(0)
  }, [text, defaultCollapsed])
  const ranges = useMemo(() => (expanded ? splitSafeRanges(text) : []), [expanded, text])
  const bytes = useMemo(() => utf8ByteLength(text), [text])
  if (!expanded) {
    return (
      <div
        className='reqm-row'
        style={{ justifyContent: 'space-between', padding: '8px 10px', borderRadius: 'var(--fc-r-md)', background: 'var(--fc-block)' }}
      >
        <span className='reqm-sub'>{t('内容较大（{size}），已折叠以免界面卡顿', { size: formatByteSize(bytes) })}</span>
        <button type='button' className='fc-btn is-sm is-pill' onClick={() => setExpanded(true)}>
          {t('分段查看')}
        </button>
      </div>
    )
  }
  const totalPages = Math.max(1, ranges.length)
  const safePage = Math.min(page, totalPages - 1)
  const [start, end] = ranges[safePage] || [0, text.length]
  const slice = text.slice(start, end)
  return (
    <div className='reqm-stack' style={{ gap: 6 }}>
      <pre className='reqm-pre' tabIndex={0} aria-label={label}>{slice}</pre>
      {totalPages > 1 || defaultCollapsed ? (
        <div className='reqm-row' style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
          <span className='reqm-sub' style={{ fontFamily: 'ui-monospace, monospace' }}>
            {totalPages > 1
              ? t('第 {page} / {total} 段（共 {size}）', { page: safePage + 1, total: totalPages, size: formatByteSize(bytes) })
              : formatByteSize(bytes)}
          </span>
          <div className='reqm-row' style={{ gap: 6 }}>
            {totalPages > 1 ? (
              <>
                <button
                  type='button'
                  className='fc-btn is-sm is-pill'
                  disabled={safePage <= 0}
                  onClick={() => setPage(p => Math.max(0, p - 1))}
                >
                  {t('上一段')}
                </button>
                <button
                  type='button'
                  className='fc-btn is-sm is-pill'
                  disabled={safePage >= totalPages - 1}
                  onClick={() => setPage(p => Math.min(totalPages - 1, p + 1))}
                >
                  {t('下一段')}
                </button>
              </>
            ) : null}
            {defaultCollapsed ? (
              <button type='button' className='fc-btn is-sm is-pill' onClick={() => { setExpanded(false); setPage(0) }}>
                {t('收起')}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  )
}

/* ─── 汇总快捷筛选条（request-summary-bar 等价） ─────────────── */

function RequestSummaryBar({
  summary,
  filters,
  runningOnly,
  onToggleStatusError,
  onPatch,
}: {
  summary: RequestSummary | null
  filters: RequestFilters
  runningOnly: boolean
  onToggleStatusError: (nextActive: boolean) => void
  onPatch: (patch: Partial<RequestFilters>) => void
}) {
  const s = summary || {
    total: 0, completed: 0, ok: 0, failed: 0, running: 0, stream: 0,
    nonStream: 0, retried: 0, sensitive: 0, privacy: 0, costUsd: null,
  }
  const failedActive = !runningOnly && filters.status === 'error'
  const nonStreamActive = filters.stream === 'non_stream'
  const retryActive = filters.event === 'retry'
  const sensitiveActive = filters.event === 'sensitive'
  const privacyActive = filters.event === 'privacy'
  const facet = (
    key: string,
    label: string,
    count: number,
    active: boolean,
    onClick: () => void,
    danger = false,
  ) => (
    <button
      key={key}
      type='button'
      className={`reqm-chip${active ? ' is-active' : ''}${danger ? ' is-danger' : ''}${count === 0 && !active ? ' is-zero' : ''}`}
      aria-pressed={active}
      onClick={onClick}
    >
      <span>{label}</span>
      <span className='reqm-chip-cnt'>{count.toLocaleString()}</span>
    </button>
  )
  return (
    <div className='reqm-scroll' role='group' aria-label={t('快速筛选')}>
      {facet('failed', t('失败'), s.failed, failedActive, () => onToggleStatusError(failedActive), true)}
      {facet('nonStream', t('非流式'), s.nonStream, nonStreamActive, () => onPatch({ stream: nonStreamActive ? '' : 'non_stream' }))}
      {facet('retry', t('重试'), s.retried, retryActive, () => onPatch({ event: retryActive ? '' : 'retry' }))}
      {facet('sensitive', t('替换'), s.sensitive, sensitiveActive, () => onPatch({ event: sensitiveActive ? '' : 'sensitive' }))}
      {facet('privacy', t('脱敏/拦截'), s.privacy, privacyActive, () => onPatch({ event: privacyActive ? '' : 'privacy' }), true)}
    </div>
  )
}

/* ─── 阶段时间线 + 耗时拆解 ─────────────────────────────────── */

function PhaseBadge({ row }: { row: RequestRow }) {
  const phase = phaseOf(row)
  const elapsed = phaseElapsedText(phaseElapsedMsOf(row))
  return (
    <span className={`reqm-phase-badge${phase ? ` phase-${phase}` : ''}`} title={phaseTitleOf(row)}>
      <span className='reqm-live-dot' aria-hidden='true' />
      <span>{phaseLabelOf(row)}</span>
      {elapsed ? <span style={{ fontWeight: 600, opacity: 0.85 }}>· {elapsed}</span> : null}
    </span>
  )
}

function PhaseTimelineBlock({ row }: { row: RequestRow }) {
  const steps = phaseTimelineOf(row)
  const running = isRequestRunning(row)
  const phase = phaseOf(row)
  const elapsed = running ? phaseElapsedText(phaseElapsedMsOf(row)) : ''
  return (
    <div className='reqm-card'>
      <div className='reqm-section-head'>
        <span className='reqm-title'>{t('阶段时间线')}</span>
        {running ? (
          <span className='reqm-sub'>
            {phaseLabelOf(row)}
            {elapsed ? ` · ${elapsed}` : ''}
          </span>
        ) : null}
      </div>
      <div className='reqm-timeline'>
        {steps.map(step => (
          <div key={step.id} className={`reqm-tl-step state-${step.state}`}>
            <span className='reqm-tl-dot' aria-hidden='true'>
              {step.state === 'done' ? '✓' : step.state === 'failed' ? '!' : ''}
            </span>
            <span className='reqm-tl-label'>{step.label}</span>
          </div>
        ))}
      </div>
      {running ? (
        <div className='reqm-sub'>
          {phaseTitleOf(row)}
          {phase === 'retrying' || phase === 'queued' ? ` · ${phaseLabelOf(row)}` : ''}
        </div>
      ) : null}
    </div>
  )
}

function TimingWaterfallBlock({ row }: { row: RequestRow }) {
  const wf: TimingWaterfall = timingWaterfallOf(row)
  const title = t('请求耗时阶段拆解')
  const totalText = wf.kind === 'failed' || wf.kind === 'non_stream' || wf.kind === 'unknown'
    ? t('总计 {time}', { time: formatDurationExact(wf.totalMs) })
    : wf.kind === 'split' && wf.running
      ? t('已用时 {time}', { time: formatDurationExact(wf.totalMs) })
      : t('总计 {time}', { time: formatDurationExact(wf.totalMs) })
  let body: React.ReactNode
  if (wf.kind === 'failed') {
    body = (
      <>
        <div className='reqm-wf-track'><div className='reqm-wf-seg is-fail' style={{ width: '100%' }} /></div>
        <div className='reqm-wf-legend'>
          <span className='reqm-wf-item'><span className='reqm-wf-dot is-fail' />{t('请求中止于 {time}', { time: formatDurationExact(wf.totalMs) })}</span>
        </div>
      </>
    )
  } else if (wf.kind === 'non_stream') {
    body = (
      <>
        <div className='reqm-wf-track'><div className='reqm-wf-seg is-sync' style={{ width: '100%' }} /></div>
        <div className='reqm-wf-legend'>
          <span className='reqm-wf-item'><span className='reqm-wf-dot is-sync' />{t('整包等待与一次返回（非流式，无首字与吐字速度）')}</span>
        </div>
      </>
    )
  } else if (wf.kind === 'split') {
    body = (
      <>
        <div className='reqm-wf-track'>
          <div className='reqm-wf-seg is-ttft' style={{ width: `${wf.ttftPct}%` }} />
          {wf.genPct > 0 ? <div className='reqm-wf-seg is-gen' style={{ width: `${wf.genPct}%` }} /> : null}
        </div>
        <div className='reqm-wf-legend'>
          <span className='reqm-wf-item'>
            <span className='reqm-wf-dot is-ttft' />
            {t('首字等待 {time}（{pct}%）', { time: formatDurationExact(wf.firstMs), pct: wf.ttftPct })}
          </span>
          <span className='reqm-wf-item'>
            <span className='reqm-wf-dot is-gen' />
            {wf.running
              ? t('持续输出 {time}（{pct}%）', { time: formatDurationExact(wf.genMs), pct: wf.genPct })
              : t('吐字生成 {time}（{pct}%）', { time: formatDurationExact(wf.genMs), pct: wf.genPct })}
            {wf.speed ? ` · ${wf.speed}` : ''}
          </span>
        </div>
      </>
    )
  } else if (wf.kind === 'running_wait') {
    body = (
      <>
        <div className='reqm-wf-track'><div className='reqm-wf-seg is-sync' style={{ width: '100%' }} /></div>
        <div className='reqm-wf-legend'>
          <span className='reqm-wf-item'><span className='reqm-wf-dot is-sync' />{t('等待上游响应中')}</span>
        </div>
      </>
    )
  } else {
    body = (
      <>
        <div className='reqm-wf-track'><div className='reqm-wf-seg is-muted' style={{ width: '100%' }} /></div>
        <div className='reqm-wf-legend'>
          <span className='reqm-wf-item'><span className='reqm-wf-dot is-muted' />{t('未记录首字拆分，仅统计总耗时')}</span>
        </div>
      </>
    )
  }
  return (
    <div className='reqm-card'>
      <div className='reqm-section-head'>
        <span className='reqm-title'>{title}</span>
        <span className='reqm-sub' style={{ fontFamily: 'ui-monospace, monospace' }}>{totalText}</span>
      </div>
      {body}
    </div>
  )
}

/* ─── 尝试明细（request-detail-pane AttemptsSection 等价） ─── */

function AttemptCard({ item, index, runningReq }: { item: RequestAttemptDetail; index: number; runningReq: boolean }) {
  const status = Number(item?.status)
  const hasStatus = item?.status !== null && item?.status !== undefined && Number.isFinite(status)
  const error = item?.error ? String(item.error) : ''
  const ok = !error && hasStatus && status >= 200 && status < 300
  const provider = providerDisplayName(item?.provider, item?.providerLabel) || t('未知')
  const account = item?.account ? String(item.account) : ''
  const retries = Array.isArray(item?.retries) ? item.retries : []
  const notice = [String(item?.notice ?? '').trim()].filter(Boolean).join(' · ')
  const bodyBytes = Number(item?.bodyBytes)
  const hasBodyBytes = item?.bodyBytes !== null && item?.bodyBytes !== undefined && Number.isFinite(bodyBytes) && bodyBytes > 0
  return (
    <div className={`reqm-attempt${error ? ' is-failed' : ok ? ' is-ok' : ''}`}>
      <div className='reqm-row' style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <div className='reqm-row' style={{ minWidth: 0, flex: 1 }}>
          <span className='reqm-attempt-num'>{index + 1}</span>
          <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
            <span style={{ fontSize: 12.5, fontWeight: 600 }}>{provider}</span>
            {account ? <span className='fc-mono reqm-sub' style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{account}</span> : null}
          </div>
        </div>
        <TonalChip tone={error ? 'danger' : hasStatus && status >= 200 && status < 300 ? 'success' : 'neutral'}>
          {error
            ? (hasStatus ? t('失败 {status}', { status: String(status) }) : t('失败'))
            : hasStatus
              ? t('成功 {status}', { status: String(status) })
              : runningReq
                ? t('响应中 · 尚无结果')
                : t('无结果记录')}
        </TonalChip>
      </div>
      {(hasBodyBytes || retries.length > 0 || notice || item?.proxyAddr) ? (
        <div className='reqm-sub' style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
          {item?.proxyAddr ? <span className='fc-mono'>{t('代理 {addr}', { addr: String(item.proxyAddr) })}</span> : null}
          {hasBodyBytes ? <span className='fc-mono'>{t('请求体积 {size}', { size: formatByteSize(bodyBytes) })}</span> : null}
          {notice ? <span>{notice}</span> : null}
          {retries.map((retry, idx) => {
            const delayMs = Number(retry?.delayMs)
            const delay = Number.isFinite(delayMs) && delayMs > 0
              ? (delayMs >= 1000
                  ? t('{n}秒后重试', { n: delayMs % 1000 === 0 ? Math.round(delayMs / 1000) : Number((delayMs / 1000).toFixed(1)) })
                  : t('{n}毫秒后重试', { n: Math.round(delayMs) }))
              : ''
            return (
              <div key={idx} className='reqm-row' style={{ justifyContent: 'space-between' }}>
                <span>{t('第 {n} 次：{reason}', { n: idx + 1, reason: String(retry?.reason || t('未知原因')) })}</span>
                {delay ? <span className='fc-mono'>{delay}</span> : null}
              </div>
            )
          })}
        </div>
      ) : null}
      {error ? <div className='reqm-err-banner' style={{ fontSize: 12 }}>{error}</div> : null}
    </div>
  )
}

function AttemptsBlock({ row, loading }: { row: RequestRow; loading: boolean }) {
  const details = Array.isArray(row.attemptDetails) ? row.attemptDetails : []
  const attempts = Number(row.attempts) || details.length
  const failedCount = details.filter(item => Boolean(item?.error)).length
  const runningReq = isRequestRunning(row)
  const show = loading || details.length > 0 || attempts > 1 || Boolean(row.error)
  if (!show) return null
  return (
    <div className='reqm-card'>
      <div className='reqm-section-head'>
        <span className='reqm-title'>{t('尝试明细')}</span>
        <span className='reqm-sub fc-mono'>
          {details.length > 0
            ? failedCount > 0
              ? t('共 {n} 轮 · 失败 {failed} 次', { n: attempts, failed: failedCount })
              : t('共 {n} 轮', { n: attempts })
            : ''}
        </span>
      </div>
      {loading && details.length === 0 ? (
        <span className='reqm-sub'>{t('正在加载明细…')}</span>
      ) : null}
      {details.map((item, index) => (
        <AttemptCard key={index} item={item} index={index} runningReq={runningReq} />
      ))}
      {details.length > 0 && details.length < attempts ? (
        <div className='reqm-sub'>
          {t('另有 {missing} 次尝试未记录明细（只保留最早的 {kept} 条）', {
            missing: attempts - details.length, kept: details.length,
          })}
        </div>
      ) : null}
    </div>
  )
}

/* ─── 原始报文视图（request-raw-panes 等价，只读展示） ─────── */

function RawView({ row, loading }: { row: RequestRow; loading: boolean }) {
  const id = String(row.id ?? '').trim()
  const [rawState, setRawState] = useState<RawLoadState>({ status: 'idle' })
  const [debugState, setDebugState] = useState<DebugLoadState>({ status: 'idle' })
  const loadedKeyRef = useRef('')

  const loadRaw = async () => {
    if (!id) {
      setRawState({ status: 'gone' })
      return
    }
    setRawState({ status: 'loading' })
    try {
      const response = await fetchRequestRaw({ id, rowId: row.rowId })
      if (response?.remoteLocalOnly === true) {
        const message = String(response.message ?? '').trim() || t('对话原文仅保存在采集端电脑本地，请在原电脑客户端中查看')
        setRawState({ status: 'error', message, retryable: false })
        return
      }
      const body = normalizeRawBodies(response)
      if (!body) {
        setRawState({ status: 'error', message: t('预览响应格式异常，请重试'), retryable: true })
        return
      }
      setRawState(hasRawBodies(body) ? { status: 'ready', body } : { status: 'gone' })
    } catch (error) {
      if (isNotFoundError(error)) setRawState({ status: 'gone' })
      else setRawState({ status: 'error', message: t('预览读取失败：{error}', { error: errorText(error) }), retryable: true })
    }
  }

  const loadDebug = async () => {
    if (!id) {
      setDebugState({ status: 'gone' })
      return
    }
    setDebugState({ status: 'loading' })
    try {
      const response = await fetchDebugTraffic(id)
      const data = normalizeDebugTraffic(response)
      if (!data) {
        setDebugState({ status: 'error', message: t('原始报文响应格式异常，请重试'), retryable: true })
        return
      }
      setDebugState(hasDebugTraffic(data) ? { status: 'ready', data } : { status: 'gone' })
    } catch (error) {
      if (isNotFoundError(error)) setDebugState({ status: 'gone' })
      else setDebugState({ status: 'error', message: t('原始报文读取失败：{error}', { error: errorText(error) }), retryable: true })
    }
  }

  useEffect(() => {
    const key = `${id}:${row.rowId ?? ''}`
    if (loadedKeyRef.current === key) return
    loadedKeyRef.current = key
    setRawState({ status: 'idle' })
    setDebugState({ status: 'idle' })
    void loadRaw()
    void loadDebug()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, row.rowId])

  const renderRawBodies = () => {
    if (rawState.status === 'idle' || rawState.status === 'loading') {
      return <div className='reqm-sub'>{t('正在读取…')}</div>
    }
    if (rawState.status === 'gone') {
      return <div className='reqm-sub'>{t('无报文原文（未开启「调试模式」，或已被清理）')}</div>
    }
    if (rawState.status === 'error') {
      return (
        <div className='reqm-stack' style={{ gap: 8 }}>
          <div className='reqm-sub'>{rawState.message}</div>
          {rawState.retryable ? (
            <button type='button' className='fc-btn is-sm is-pill' onClick={() => void loadRaw()}>{t('重试')}</button>
          ) : null}
        </div>
      )
    }
    const body = rawState.body
    const segments = [
      { key: 'requestBody', label: t('请求体'), text: body.requestBody },
      { key: 'responseBody', label: t('响应体'), text: body.responseBody },
    ]
    return (
      <div className='reqm-stack'>
        {body.truncated ? (
          <div className='reqm-sub' style={{ color: 'var(--fc-warning)' }}>
            {t('旧版本保存的正文可能已截断，无法恢复缺失内容')}
          </div>
        ) : null}
        {segments.map(seg => {
          const bytes = utf8ByteLength(seg.text)
          const collapsed = bytes > 512 * 1024
          return (
            <div key={seg.key} className='reqm-stack' style={{ gap: 6 }}>
              <div className='reqm-row' style={{ justifyContent: 'space-between' }}>
                <div className='reqm-row'>
                  <span className='reqm-label'>{seg.label}</span>
                  {bytes >= 1024 ? <span className='reqm-sub fc-mono'>{formatByteSize(bytes)}</span> : null}
                </div>
                {seg.text ? <CopyButton text={seg.text} /> : null}
              </div>
              {seg.text
                ? <PagedTextBlock text={seg.text} label={seg.label} defaultCollapsed={collapsed} />
                : <div className='reqm-sub'>{t('这条请求没有保存这一段报文')}</div>}
            </div>
          )
        })}
      </div>
    )
  }

  const renderDebug = () => {
    if (debugState.status === 'idle' || debugState.status === 'loading') {
      return <div className='reqm-sub'>{t('正在读取…')}</div>
    }
    if (debugState.status === 'gone') {
      return (
        <div className='reqm-stack' style={{ gap: 6 }}>
          <div className='reqm-sub'>{t('该请求没有保存原始报文（未开启「调试模式」，或记录已超出保留条数）')}</div>
          <div className='reqm-sub reqm-muted'>{t('在设置 → 通用里开启「调试模式」后，新发生的请求才会保存报文')}</div>
        </div>
      )
    }
    if (debugState.status === 'error') {
      return (
        <div className='reqm-stack' style={{ gap: 8 }}>
          <div className='reqm-sub'>{debugState.message}</div>
          {debugState.retryable ? (
            <button type='button' className='fc-btn is-sm is-pill' onClick={() => void loadDebug()}>{t('重试')}</button>
          ) : null}
        </div>
      )
    }
    const data = debugState.data
    const segments = debugTrafficSegments(data)
    return (
      <div className='reqm-stack'>
        <div className='reqm-sub' style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          {data.url ? <span className='fc-mono' style={{ wordBreak: 'break-all' }}>URL: {data.url}</span> : null}
          {data.provider ? <span>{t('提供商: {provider}', { provider: data.provider })}</span> : null}
          <span>{t('上游状态码: {status}', { status: data.status })}</span>
        </div>
        {data.truncated ? (
          <div className='reqm-sub' style={{ color: 'var(--fc-warning)' }}>
            {t('这条报文由旧版本截断保存，缺失内容无法恢复')}
          </div>
        ) : (
          <div className='reqm-sub reqm-muted'>
            {t('内容按原样保存，请求头中的凭据字段已替换为 [redacted]')}
          </div>
        )}
        {segments.map(seg => {
          const bytes = utf8ByteLength(seg.text)
          const collapsed = bytes > 512 * 1024
          return (
            <div key={seg.key} className='reqm-stack' style={{ gap: 6 }}>
              <div className='reqm-row' style={{ justifyContent: 'space-between' }}>
                <div className='reqm-row'>
                  <span className='reqm-label'>{seg.label}</span>
                  {bytes >= 1024 ? <span className='reqm-sub fc-mono'>{formatByteSize(bytes)}</span> : null}
                </div>
                {seg.text ? <CopyButton text={seg.text} /> : null}
              </div>
              {seg.text
                ? <PagedTextBlock text={seg.text} label={seg.label} defaultCollapsed={collapsed} />
                : <div className='reqm-sub'>{t('这条请求没有保存这一段报文')}</div>}
            </div>
          )
        })}
      </div>
    )
  }

  return (
    <div className='reqm-stack'>
      <div className='reqm-card'>
        <div className='reqm-section-head'>
          <span className='reqm-title'>{t('原始报文')}</span>
        </div>
        {renderDebug()}
      </div>
      <div className='reqm-card'>
        <div className='reqm-section-head'>
          <span className='reqm-title'>{t('预览对话')}</span>
        </div>
        {loading ? <div className='reqm-sub'>{t('正在读取…')}</div> : renderRawBodies()}
      </div>
    </div>
  )
}

/* ─── 详情视图 ──────────────────────────────────────────────── */

function modelWithReasoning(row: RequestRow): string {
  const name = String(row.model || row.clientModel || '').trim() || t('未知模型')
  const level = String(row.upstreamReasoning || row.clientReasoning || '').trim()
  if (!level) return name
  const lower = name.toLowerCase()
  if (lower.endsWith(`(${level.toLowerCase()})`) || lower.endsWith(`（${level.toLowerCase()}）`)) return name
  return `${name}(${level})`
}

function clientLabelOf(row: RequestRow): string {
  const label = String(row.clientLabel || '').trim()
  if (label) return label
  const client = String(row.client || '').trim()
  return client || t('未记录客户端')
}

function apiKeyLabelOf(row: RequestRow): string {
  const name = String(row.apiKeyName || '').trim()
  if (name) return name
  const source = String(row.apiKeySource || '').trim()
  return source || '—'
}

function TimingKpis({ row }: { row: RequestRow }) {
  const pricing = usePricingDisplay()
  const running = isRequestRunning(row)
  const ok = isRequestOk(row)
  const total = Number(row.totalTokens) || 0
  const prompt = Number(row.promptTokens) || 0
  const completion = Number(row.completionTokens) || 0
  const cacheRead = Number(row.cacheReadTokens) || 0
  const cacheWrite = Number(row.cacheCreationTokens) || 0
  const cachePct = prompt > 0 && cacheRead > 0 ? (cacheRead / prompt) * 100 : null
  const hasCost = row.costUsd !== null && row.costUsd !== undefined && Number.isFinite(Number(row.costUsd))
  const hasCredit = row.credit !== null && row.credit !== undefined && Number.isFinite(Number(row.credit))
  const costText = hasCost
    ? formatCost(Number(row.costUsd), pricing.currency, pricing.exchangeRate)
    : hasCredit
      ? t('{credit} 积分', { credit: String(row.credit) })
      : '—'
  const costSub = hasCost ? (row.priceSource ? pricingSourceLabel(row.priceSource) : '') : ''
  const speedText = !running && ok ? timingWaterfallOf(row).kind === 'split'
    ? (timingWaterfallOf(row) as Extract<TimingWaterfall, { kind: 'split' }>).speed
    : ''
    : ''
  return (
    <div className='reqm-kpi-grid'>
      <div className='reqm-kpi'>
        <span className='reqm-label'>{t('总 Token')}</span>
        <span className='reqm-kpi-value fc-mono'>{formatTokenCount(total)}</span>
        <span className='reqm-sub'>{t('入 {in} · 出 {out}', { in: formatTokenCount(prompt), out: formatTokenCount(completion) })}</span>
      </div>
      <div className='reqm-kpi'>
        <span className='reqm-label'>{t('缓存命中')}</span>
        <span className='reqm-kpi-value fc-mono'>
          {cachePct !== null ? `${cachePct.toFixed(1)}%` : formatTokenCount(cacheRead)}
        </span>
        <span className='reqm-sub'>
          {cacheWrite > 0
            ? t('读 {read} · 写 {write}', { read: formatTokenCount(cacheRead), write: formatTokenCount(cacheWrite) })
            : t('读 {read}', { read: formatTokenCount(cacheRead) })}
        </span>
      </div>
      <div className='reqm-kpi'>
        <span className='reqm-label'>{t('预估费用')}</span>
        <span className='reqm-kpi-value fc-mono'>{costText}</span>
        {costSub ? <span className='reqm-sub'>{costSub}</span> : null}
      </div>
      <div className='reqm-kpi'>
        <span className='reqm-label'>{t('总耗时')}</span>
        <span className='reqm-kpi-value fc-mono'>{running ? t('进行中') : formatDuration(row.durationMs)}</span>
        {!running && row.firstResponseMs ? (
          <span className='reqm-sub'>{t('首字响应')} {formatDuration(row.firstResponseMs)}</span>
        ) : speedText ? (
          <span className='reqm-sub'>{speedText}</span>
        ) : null}
      </div>
    </div>
  )
}

function RequestDetailView({
  row,
  loadingDetail,
  onBack,
  onOpenTrace,
  onRefresh,
  onListChanged,
  clock,
}: {
  row: RequestRow
  loadingDetail: boolean
  onBack: () => void
  onOpenTrace: () => void
  onRefresh: () => void
  onListChanged: () => void
  clock: number
}) {
  const [tab, setTab] = useState<'overview' | 'raw'>('overview')
  const [terminateState, setTerminateState] = useState<'idle' | 'confirm' | 'pending' | 'accepted'>('idle')
  const [actionHint, setActionHint] = useState('')
  const [rowAt, setRowAt] = useState(() => Date.now())
  useEffect(() => {
    setRowAt(Date.now())
  }, [row.phaseElapsedMs, row.phaseStartedAt, row.id, row.rowId])
  const drift = Math.max(0, clock - rowAt)
  const displayRow = withPhaseDrift(row, drift)
  const running = isRequestRunning(displayRow)
  const ok = isRequestOk(displayRow)
  const streamState = (() => {
    if (displayRow.isStream === true) return 'stream'
    if (displayRow.isStream === false) return 'non_stream'
    return ''
  })()
  const proto = describeRequestProtocol(displayRow.clientProtocol, displayRow.upstreamProtocol, undefined, {
    provider: displayRow.provider,
    isStream: displayRow.isStream,
  })
  const canShowRaw = Boolean(displayRow.id) && displayRow.origin !== 'local_direct'
  const hits = Array.isArray(displayRow.sensitiveHits) ? displayRow.sensitiveHits : []
  const privacyHits = Array.isArray(displayRow.privacyHits) ? displayRow.privacyHits : []

  useEffect(() => {
    setTab('overview')
    setTerminateState('idle')
    setActionHint('')
  }, [row.id, row.rowId])

  async function handleTerminate() {
    const id = String(row.id ?? '').trim()
    if (!id || !running) return
    setTerminateState('pending')
    setActionHint('')
    try {
      await terminateRequest(id)
      setTerminateState('accepted')
      const hint = t('已受理终止：上游连接已断开，列表稍后刷新为「请求已被手动终止」')
      setActionHint(hint)
      store.toast(hint, 'success')
      onRefresh()
      window.setTimeout(onListChanged, 1200)
    } catch (error) {
      setTerminateState('idle')
      const message = t('终止失败：{error}', { error: errorText(error) })
      setActionHint(message)
      store.toast(message, 'danger')
    }
  }

  return (
    <div className='reqm-stack'>
      <div className='reqm-card'>
        <div className='reqm-row' style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
          <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span className='reqm-title fc-mono' style={{ wordBreak: 'break-all' }}>{modelWithReasoning(displayRow)}</span>
            <div className='reqm-wrap'>
              {running ? (
                <PhaseBadge row={displayRow} />
              ) : (
                <TonalChip tone={ok ? 'success' : 'danger'}>
                  {displayRow.status ? `HTTP ${displayRow.status}` : t('失败')}
                </TonalChip>
              )}
              {streamState ? (
                <TonalChip tone={streamState === 'stream' ? 'success' : 'neutral'}>
                  {streamState === 'stream' ? t('流式') : t('非流式')}
                </TonalChip>
              ) : null}
              {displayRow.origin === 'local_direct' ? <TonalChip tone='primary'>{t('本机直连')}</TonalChip> : null}
              {loadingDetail ? <TonalChip>{t('正在加载请求详情…')}</TonalChip> : null}
            </div>
            <span className='reqm-sub fc-mono'>{formatDateTime(displayRow.ts)}</span>
          </div>
          <div className='reqm-row'>
            {displayRow.id ? (
              <button
                type='button'
                className='fc-btn is-tonal is-sm is-pill'
                onClick={onOpenTrace}
              >
                {t('查看执行追踪')}
              </button>
            ) : null}
            <button type='button' className='fc-btn is-sm is-pill' onClick={onBack}>
              {t('返回列表')}
            </button>
          </div>
        </div>
        {displayRow.error ? <div className='reqm-err-banner'>{String(displayRow.error)}</div> : null}
        {actionHint ? <div className='reqm-sub'>{actionHint}</div> : null}
        {running && !displayRow.error ? (
          <div className='reqm-detail-actions'>
            {terminateState === 'confirm' ? (
              <div className='reqm-confirm-box' style={{ width: '100%' }}>
                <div>{t('确定终止这条正在转发的请求？上游连接会立即断开，明细将记为「请求已被手动终止」。')}</div>
                <div className='reqm-row' style={{ justifyContent: 'flex-end' }}>
                  <button
                    type='button'
                    className='fc-btn is-sm is-pill'
                    onClick={() => setTerminateState('idle')}
                  >
                    {t('取消')}
                  </button>
                  <button
                    type='button'
                    className='fc-btn is-danger is-sm is-pill'
                    onClick={() => void handleTerminate()}
                  >
                    {t('终止')}
                  </button>
                </div>
              </div>
            ) : (
              <button
                type='button'
                className='fc-btn is-danger is-sm is-pill'
                disabled={terminateState !== 'idle'}
                onClick={() => setTerminateState('confirm')}
                title={t('断开上游连接，明细记为「请求已被手动终止」')}
              >
                {t('终止请求')}
              </button>
            )}
          </div>
        ) : null}
      </div>

      {canShowRaw ? (
        <SegmentedControl
          options={[
            { id: 'overview', label: t('概览') },
            { id: 'raw', label: t('原始报文') },
          ]}
          value={tab}
          onChange={setTab}
        />
      ) : null}

      {tab === 'raw' && canShowRaw ? (
        <RawView row={displayRow} loading={loadingDetail} />
      ) : (
        <>
          <PhaseTimelineBlock row={displayRow} />
          <TimingWaterfallBlock row={displayRow} />
          <TimingKpis row={displayRow} />
          <div className='reqm-card'>
            <div className='reqm-section-head'>
              <span className='reqm-title'>{t('转发与网络')}</span>
            </div>
            <div className='reqm-kv'>
              <span className='reqm-kv-k'>{t('提供商')}</span>
              <span className='reqm-kv-v'>{providerDisplayName(displayRow.provider, displayRow.providerLabel)}</span>
              <span className='reqm-kv-k'>{t('账号')}</span>
              <span className='reqm-kv-v'>{displayRow.accountName || displayRow.accountId || '—'}</span>
              <span className='reqm-kv-k'>{t('来源软件')}</span>
              <span className='reqm-kv-v'>{clientLabelOf(displayRow)}</span>
              <span className='reqm-kv-k'>{t('客户端 IP')}</span>
              <span className='reqm-kv-v fc-mono'>{displayRow.clientIp || '—'}</span>
              <span className='reqm-kv-k'>API Key</span>
              <span className='reqm-kv-v fc-mono'>{displayRow.origin === 'local_direct' ? t('未经过网关') : apiKeyLabelOf(displayRow)}</span>
              <span className='reqm-kv-k'>{t('协议转换')}</span>
              <span className='reqm-kv-v fc-mono'>{proto.inlineText || '—'}</span>
              <span className='reqm-kv-k'>{t('思考等级')}</span>
              <span className='reqm-kv-v fc-mono'>{displayRow.upstreamReasoning || displayRow.clientReasoning || '—'}</span>
              <span className='reqm-kv-k'>{t('请求 ID')}</span>
              <span className='reqm-kv-v fc-mono' style={{ wordBreak: 'break-all' }}>{displayRow.id || '—'}</span>
              <span className='reqm-kv-k'>{t('上游 Request ID')}</span>
              <span className='reqm-kv-v fc-mono' style={{ wordBreak: 'break-all' }}>{displayRow.upstreamRequestId || '—'}</span>
              <span className='reqm-kv-k'>{t('下游 Request ID')}</span>
              <span className='reqm-kv-v fc-mono' style={{ wordBreak: 'break-all' }}>{displayRow.downstreamRequestId || '—'}</span>
              <span className='reqm-kv-k'>{t('尝试次数')}</span>
              <span className='reqm-kv-v fc-mono'>{displayRow.attempts ?? 1}</span>
            </div>
          </div>
          <AttemptsBlock row={displayRow} loading={loadingDetail} />
          {hits.length > 0 || privacyHits.length > 0 ? (
            <div className='reqm-card'>
              <div className='reqm-title'>{t('内容处理')}</div>
              {hits.length > 0 ? (
                <div className='reqm-stack' style={{ gap: 4 }}>
                  <span className='reqm-label'>{t('关键词替换')}</span>
                  <div className='reqm-wrap'>
                    {hits.map((hit, index) => (
                      <TonalChip key={index}>{`${String(hit?.word ?? '')} × ${String(Number(hit?.count) || 0)}`}</TonalChip>
                    ))}
                  </div>
                </div>
              ) : null}
              {privacyHits.length > 0 ? (
                <div className='reqm-stack' style={{ gap: 4 }}>
                  <span className='reqm-label'>{t('隐私脱敏')}</span>
                  <div className='reqm-wrap'>
                    {privacyHits.map((hit, index) => {
                      const count = Number(hit?.count) || 0
                      const restored = Number(hit?.restored) || 0
                      return (
                        <TonalChip key={index} tone={hit?.action === 'block' ? 'danger' : 'warning'}>
                          {`${String(hit?.kind ?? '')} · ${String(hit?.action ?? 'mask')} × ${count}`}
                          {restored > 0 ? t('（已还原 {n}）', { n: restored }) : ''}
                        </TonalChip>
                      )
                    })}
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}
        </>
      )}
    </div>
  )
}

/* ─── 筛选底部弹层 ─────────────────────────────────────────── */

function RequestsFilterSheet({
  value,
  options,
  pageSize,
  onApply,
  onClose,
}: {
  value: RequestFilterState
  options: RequestFilterOptions
  pageSize: number
  onApply: (next: RequestFilterState & { pageSize: number }) => void
  onClose: () => void
}) {
  const [filters, setFilters] = useState<RequestFilters>(value.filters)
  const [range, setRange] = useState<RequestRange>(value.range)
  const [custom, setCustom] = useState<RequestCustomDates>(value.custom)
  const [runningOnly, setRunningOnly] = useState(value.runningOnly)
  const [size, setSize] = useState(pageSize)
  const [picker, setPicker] = useState<ModalPickerKind | null>(null)

  const clientOptions: PickerOption[] = useMemo(() => {
    const list: PickerOption[] = [{ value: ALL_CLIENTS, label: t('全部来源') }]
    const seen = new Set<string>([ALL_CLIENTS])
    for (const item of options.clients || []) {
      const rawValue = String(item.value ?? '')
      const val = clientFilterValue(rawValue)
      if (seen.has(val)) continue
      seen.add(val)
      list.push({ value: val, label: rawValue ? String(item.label || rawValue) : t('未记录客户端') })
    }
    if (filters.client && !seen.has(filters.client)) {
      list.push({
        value: filters.client,
        label: filters.client === UNKNOWN_CLIENT ? t('未记录客户端') : filters.client,
      })
    }
    return list
  }, [options.clients, filters.client])

  const providerOptions: PickerOption[] = useMemo(() => {
    const list: PickerOption[] = [{ value: '', label: t('全部提供商') }]
    const seen = new Set<string>([''])
    for (const item of options.providers || []) {
      const id = String(item.id ?? '').trim()
      if (!id || seen.has(id)) continue
      seen.add(id)
      list.push({ value: id, label: providerDisplayName(id, item.label) })
    }
    if (filters.provider && !seen.has(filters.provider)) {
      list.push({ value: filters.provider, label: providerDisplayName(filters.provider) })
    }
    return list
  }, [options.providers, filters.provider])

  const modelOptions: PickerOption[] = useMemo(() => {
    const list: PickerOption[] = [{ value: '', label: t('全部模型') }]
    const seen = new Set<string>([''])
    for (const model of options.models || []) {
      const name = String(model ?? '')
      if (!name || seen.has(name)) continue
      seen.add(name)
      list.push({ value: name, label: name })
    }
    if (filters.model && !seen.has(filters.model)) list.push({ value: filters.model, label: filters.model })
    return list
  }, [options.models, filters.model])

  const apiKeyOptions: PickerOption[] = useMemo(() => {
    const list: PickerOption[] = [{ value: '', label: t('全部 API Key') }]
    const seen = new Set<string>([''])
    for (const item of options.apiKeys || []) {
      const val = String(item.value ?? '')
      if (!val || seen.has(val)) continue
      seen.add(val)
      list.push({ value: val, label: String(item.label || val) })
    }
    if (filters.apiKey && !seen.has(filters.apiKey)) list.push({ value: filters.apiKey, label: filters.apiKey })
    return list
  }, [options.apiKeys, filters.apiKey])

  const statusOptions = requestStatusOptions()
  const originOptions = requestOriginOptions()
  const eventOptions = requestEventOptions()
  const streamOptions = requestStreamOptions()
  const rangeOptions = requestRangeOptions()
  const today = new Date()
  const todayKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
  const statusTab = statusTabOf(filters, runningOnly)

  const setStatusTab = (tab: RequestStatusTab) => {
    const next = applyStatusTab(filters, tab)
    setFilters(next.filters)
    setRunningOnly(next.runningOnly)
  }

  const resetDraft = () => {
    setFilters({ ...DEFAULT_REQUEST_FILTERS })
    setRange('all')
    setCustom(defaultCustomDates())
    setRunningOnly(false)
    setSize(50)
  }

  return (
    <>
      <BottomSheet
        open
        title={t('筛选条件')}
        onClose={onClose}
        footer={
          <div style={{ display: 'flex', gap: 10, width: '100%' }}>
            <button type='button' className='fc-btn' style={{ flex: 1 }} onClick={resetDraft}>
              {t('重置')}
            </button>
            <button
              type='button'
              className='fc-btn is-primary'
              style={{ flex: 1 }}
              onClick={() => onApply({ filters, range, custom, runningOnly, pageSize: size })}
            >
              {t('应用')}
            </button>
          </div>
        }
      >
        <SectionHeader title={t('请求结果')} />
        <div className='reqm-wrap'>
          {statusOptions.map(opt => (
            <button
              key={opt.id}
              type='button'
              className={`reqm-chip${statusTab === opt.id ? ' is-active' : ''}`}
              onClick={() => setStatusTab(opt.id)}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <SectionHeader title={t('来源软件')} />
        <PickerTrigger
          valueLabel={clientOptions.find(item => item.value === filters.client)?.label || t('全部来源')}
          ariaLabel={t('按客户端筛选')}
          onClick={() => setPicker('client')}
        />

        <div>
          <FieldLabel>{t('客户端 IP')}</FieldLabel>
          <input
            className='reqm-input fc-mono'
            type='text'
            inputMode='text'
            value={filters.clientIp === '__unknown__' ? '' : filters.clientIp}
            placeholder={t('输入 IP，如 192.168.1.10')}
            aria-label={t('按客户端 IP 筛选')}
            onChange={e => setFilters(prev => ({ ...prev, clientIp: e.target.value }))}
          />
        </div>

        <div>
          <FieldLabel>{t('提供商')}</FieldLabel>
          <PickerTrigger
            valueLabel={providerOptions.find(item => item.value === filters.provider)?.label || t('全部提供商')}
            ariaLabel={t('按提供商筛选')}
            onClick={() => setPicker('provider')}
          />
        </div>

        <div>
          <FieldLabel>{t('模型')}</FieldLabel>
          <PickerTrigger
            valueLabel={modelOptions.find(item => item.value === filters.model)?.label || t('全部模型')}
            ariaLabel={t('按模型筛选')}
            onClick={() => setPicker('model')}
          />
        </div>

        <div>
          <FieldLabel>API Key</FieldLabel>
          <PickerTrigger
            valueLabel={apiKeyOptions.find(item => item.value === filters.apiKey)?.label || t('全部 API Key')}
            ariaLabel={t('按 API Key 筛选')}
            onClick={() => setPicker('apiKey')}
          />
        </div>

        <SectionHeader title={t('记录来源')} />
        <div className='reqm-wrap'>
          {originOptions.map(opt => (
            <button
              key={opt.id || 'all'}
              type='button'
              className={`reqm-chip${filters.origin === opt.id ? ' is-active' : ''}`}
              aria-label={t('按记录来源筛选')}
              onClick={() => setFilters(prev => ({ ...prev, origin: opt.id }))}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <SectionHeader title={t('网关处理')} />
        <div className='reqm-wrap'>
          {eventOptions.map(opt => (
            <button
              key={opt.id || 'all'}
              type='button'
              className={`reqm-chip${filters.event === opt.id ? ' is-active' : ''}`}
              aria-label={t('按网关处理筛选')}
              onClick={() => setFilters(prev => ({ ...prev, event: opt.id }))}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <SectionHeader title={t('传输方式')} />
        <div className='reqm-wrap'>
          {streamOptions.map(opt => (
            <button
              key={opt.id || 'all'}
              type='button'
              className={`reqm-chip${filters.stream === opt.id ? ' is-active' : ''}`}
              aria-label={t('按传输方式筛选')}
              onClick={() => setFilters(prev => ({ ...prev, stream: opt.id }))}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <SectionHeader title={t('时间范围')} />
        <div className='reqm-wrap'>
          {rangeOptions.map(opt => (
            <button
              key={opt.id}
              type='button'
              className={`reqm-chip${range === opt.id ? ' is-active' : ''}`}
              onClick={() => setRange(opt.id)}
            >
              {opt.label}
            </button>
          ))}
        </div>
        {range === 'custom' ? (
          <div className='reqm-stack' style={{ gap: 8 }}>
            <div className='reqm-row'>
              <div style={{ flex: 1, minWidth: 0 }}>
                <FieldLabel>{t('开始日期')}</FieldLabel>
                <input
                  className='reqm-input'
                  type='date'
                  value={custom.start}
                  max={custom.end < todayKey ? custom.end : todayKey}
                  onChange={e => setCustom(prev => updateCustomDates(prev, { start: e.target.value }))}
                />
              </div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <FieldLabel>{t('结束日期')}</FieldLabel>
                <input
                  className='reqm-input'
                  type='date'
                  value={custom.end}
                  min={custom.start}
                  max={todayKey}
                  onChange={e => setCustom(prev => updateCustomDates(prev, { end: e.target.value }))}
                />
              </div>
            </div>
            <div className='reqm-row' style={{ justifyContent: 'space-between' }}>
              <span className='reqm-sub'>{t('仅生产口径')}</span>
              <CommonSwitch
                checked={custom.productionOnly === true}
                onChange={checked => setCustom(prev => ({ ...prev, productionOnly: checked }))}
              />
            </div>
            <div className='reqm-row' style={{ justifyContent: 'space-between' }}>
              <span className='reqm-sub'>{t('仅已完成')}</span>
              <CommonSwitch
                checked={custom.completedOnly === true && !runningOnly}
                disabled={runningOnly}
                onChange={checked => setCustom(prev => ({ ...prev, completedOnly: checked }))}
              />
            </div>
          </div>
        ) : null}

        <SectionHeader title={t('每页条数')} />
        <div className='reqm-wrap'>
          {REQUEST_PAGE_SIZES.map(item => (
            <button
              key={item}
              type='button'
              className={`reqm-chip${size === item ? ' is-active' : ''}`}
              onClick={() => setSize(item)}
            >
              {item}
            </button>
          ))}
        </div>
      </BottomSheet>

      <PickerSheet
        open={picker === 'client'}
        title={t('按客户端筛选')}
        options={clientOptions}
        value={filters.client}
        searchable={clientOptions.length > 8}
        searchPlaceholder={t('搜索来源')}
        onSelect={v => setFilters(prev => ({ ...prev, client: v }))}
        onClose={() => setPicker(null)}
      />
      <PickerSheet
        open={picker === 'provider'}
        title={t('按提供商筛选')}
        options={providerOptions}
        value={filters.provider}
        searchable={providerOptions.length > 8}
        searchPlaceholder={t('搜索提供商')}
        onSelect={v => setFilters(prev => ({ ...prev, provider: v }))}
        onClose={() => setPicker(null)}
      />
      <PickerSheet
        open={picker === 'model'}
        title={t('按模型筛选')}
        options={modelOptions}
        value={filters.model}
        searchable={modelOptions.length > 8}
        searchPlaceholder={t('搜索模型')}
        onSelect={v => setFilters(prev => ({ ...prev, model: v }))}
        onClose={() => setPicker(null)}
      />
      <PickerSheet
        open={picker === 'apiKey'}
        title={t('按 API Key 筛选')}
        options={apiKeyOptions}
        value={filters.apiKey}
        searchable={apiKeyOptions.length > 8}
        searchPlaceholder={t('搜索 API Key')}
        onSelect={v => setFilters(prev => ({ ...prev, apiKey: v }))}
        onClose={() => setPicker(null)}
      />
    </>
  )
}

/* ─── 清理底部弹层（request-clear-modal 等价，带二次确认） ───── */

function ClearRequestsSheet({
  state,
  hasFilters,
  onClose,
  onCleared,
}: {
  state: RequestFilterState
  hasFilters: boolean
  onClose: () => void
  onCleared: () => void
}) {
  const [clearRaw, setClearRaw] = useState(true)
  const [clearRequests, setClearRequests] = useState(true)
  const [clearReports, setClearReports] = useState(false)
  const [preview, setPreview] = useState<{ status: 'loading' } | { status: 'failed' } | { status: 'ready'; data: ClearPreview }>({ status: 'loading' })
  const [hint, setHint] = useState('')
  const [vacuumRunning, setVacuumRunning] = useState(false)
  const [clearing, setClearing] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const queryRef = useRef(buildRequestFilterParams(state.filters, state.range, state.custom, state.runningOnly))

  const effectiveRaw = clearRaw || clearRequests
  const effectiveReports = !hasFilters && clearReports
  const rawLocked = clearRequests

  async function refreshPreview() {
    setPreview({ status: 'loading' })
    try {
      const response = await fetchClearPreview(queryRef.current)
      const data = normalizeClearPreview(response)
      if (!data) throw new Error(t('清理预览数据不完整'))
      setPreview({ status: 'ready', data })
      if (data.vacuumRunning) setVacuumRunning(true)
    } catch (error) {
      setPreview({ status: 'failed' })
      setHint(t('预览读取失败：{error}', { error: errorText(error) }))
    }
  }

  useEffect(() => {
    void refreshPreview()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (!vacuumRunning) return
    const timer = window.setInterval(() => {
      void (async () => {
        try {
          const data = normalizeClearPreview(await fetchClearPreview(queryRef.current))
          if (!data) return
          setPreview({ status: 'ready', data })
          if (!data.vacuumRunning) {
            setVacuumRunning(false)
            setHint('')
            store.toast(t('✅ 压缩完成'), 'success')
          }
        } catch {
          /* 压缩在后台跑，单次预览失败继续下一拍 */
        }
      })()
    }, 3000)
    return () => window.clearInterval(timer)
  }, [vacuumRunning])

  async function handleCompact() {
    if (vacuumRunning) return
    setVacuumRunning(true)
    try {
      await compactRequestsDb()
      setHint(t('压缩已在后台开始，完成后会自动提示'))
    } catch (error) {
      const message = errorText(error)
      if (/409|正在进行/.test(message)) {
        store.toast(t('压缩已在进行中'), 'info')
        setHint(t('压缩已在进行中，接上它的进度等待完成'))
        setVacuumRunning(true)
        return
      }
      setVacuumRunning(false)
      const text = t('压缩失败：{message}', { message })
      setHint(text)
      store.toast(text, 'danger')
    }
  }

  function toggleRequests(checked: boolean) {
    if (clearing) return
    setClearRequests(checked)
    if (checked) setClearRaw(true)
  }

  async function executeClear() {
    if (clearing || preview.status !== 'ready') return
    setClearing(true)
    try {
      const query = buildClearRequestQuery(state, { clearRaw, clearRequests, clearReports })
      const result = await clearRequestsWithQuery(query)
      const deleted = Number(result?.deleted)
      const upstream = Number(result?.upstreamRaw)
      const downstream = Number(result?.downstreamRaw)
      if (!Number.isFinite(deleted) || !Number.isFinite(upstream) || !Number.isFinite(downstream)) {
        store.toast(t('清理请求已返回，但结果数据不完整，请刷新后确认。'), 'danger')
      } else {
        const parts: string[] = []
        if (effectiveRaw) {
          parts.push(t('清理报文原文（上游 {upstream} 条、下游 {downstream} 条）', { upstream, downstream }))
        }
        if (clearRequests) parts.push(t('删除请求记录 {count} 条', { count: deleted }))
        if (effectiveReports) parts.push(t('清空用量统计与报表'))
        store.toast(t('已清理：{items}', { items: parts.join('、') }), 'success')
      }
      onCleared()
    } catch (error) {
      const message = errorText(error)
      const text = t('清理失败：{message}', { message })
      setHint(text)
      store.toast(text, 'danger')
      setClearing(false)
      setConfirming(false)
    }
  }

  const data = preview.status === 'ready' ? preview.data : null
  const hasRawData = Boolean(data && data.raw > 0)
  const hasRequestData = Boolean(data && data.all > 0)
  const hasReportData = Boolean(data && (data.reportDays > 0 || data.creditRows > 0 || data.all > 0))
  const hasSelection = effectiveRaw || clearRequests || effectiveReports
  const canClear = Boolean(
    data
    && data.downstreamRaw !== null
    && data.upstreamRaw !== null
    && hasSelection
    && ((effectiveRaw && hasRawData) || (clearRequests && hasRequestData) || (effectiveReports && hasReportData)),
  )
  const scope = hasFilters ? t('当前筛选范围') : t('全部数据')
  const previewLine = preview.status === 'ready' && data
    ? data.downstreamRaw === null || data.upstreamRaw === null
      ? t('当前网关未提供上游 / 下游清理统计，请更新网关后再清理。')
      : !hasSelection
        ? t('请至少勾选一项要清理的数据。')
        : t('数据库占用 {db}', { db: formatByteSize(data.dbBytes) })
    : preview.status === 'failed'
      ? t('预览读取失败')
      : t('正在统计…')

  const actionParts: string[] = []
  if (data) {
    if (effectiveRaw) actionParts.push(t('清理报文原文（上游 {upstream} 条、下游 {downstream} 条）', { upstream: data.upstreamRaw ?? 0, downstream: data.downstreamRaw ?? 0 }))
    if (clearRequests) actionParts.push(t('删除请求记录 {count} 条', { count: data.all }))
    if (effectiveReports) actionParts.push(t('清空用量统计与报表'))
  }

  return (
    <BottomSheet
      open
      title={t('清理请求日志')}
      onClose={() => { if (!clearing) onClose() }}
      footer={
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, width: '100%', justifyContent: 'flex-end' }}>
          <button
            type='button'
            className='fc-btn is-sm is-pill'
            disabled={vacuumRunning}
            onClick={() => void handleCompact()}
          >
            {vacuumRunning ? t('压缩中…') : t('压缩数据库')}
          </button>
          <button type='button' className='fc-btn is-sm is-pill' disabled={clearing} onClick={onClose}>
            {t('取消')}
          </button>
          <button
            type='button'
            className='fc-btn is-danger is-sm is-pill'
            disabled={clearing || !canClear}
            onClick={() => { if (!confirming) setConfirming(true) }}
          >
            {clearing ? t('清理中…') : t('执行清理')}
          </button>
        </div>
      }
    >
      <div className='reqm-sub'>
        <span className='reqm-chip' style={{ cursor: 'default' }}>{scope}</span>
      </div>

      <button
        type='button'
        className={`reqm-check-card${effectiveRaw ? ' is-checked' : ''}${rawLocked ? ' is-disabled' : ''}`}
        disabled={clearing || rawLocked}
        onClick={() => { if (!rawLocked) setClearRaw(prev => !prev) }}
      >
        <span className='reqm-check-box'>{effectiveRaw ? '✓' : ''}</span>
        <span style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
          <span className='reqm-row' style={{ justifyContent: 'space-between' }}>
            <span style={{ fontSize: 13, fontWeight: 700 }}>{t('原始报文')}</span>
            {data && data.upstreamRaw !== null && data.downstreamRaw !== null ? (
              <span className='reqm-sub fc-mono'>{t('上游 {upstream} 条 · 下游 {downstream} 条', { upstream: data.upstreamRaw, downstream: data.downstreamRaw })}</span>
            ) : null}
          </span>
          <span className='reqm-sub'>{t('清理「预览对话」与「原始报文」正文，释放主要磁盘空间，不影响请求列表与用量报表。')}</span>
        </span>
      </button>

      <button
        type='button'
        className={`reqm-check-card${clearRequests ? ' is-checked' : ''}`}
        disabled={clearing}
        onClick={() => toggleRequests(!clearRequests)}
      >
        <span className='reqm-check-box'>{clearRequests ? '✓' : ''}</span>
        <span style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
          <span className='reqm-row' style={{ justifyContent: 'space-between' }}>
            <span style={{ fontSize: 13, fontWeight: 700 }}>{t('请求记录')}</span>
            {data ? <span className='reqm-sub fc-mono'>{t('{count} 条明细', { count: data.all })}</span> : null}
          </span>
          <span className='reqm-sub'>{t('删除请求列表中的明细记录，并同步清理关联的报文原文；默认完整保留报表模块中的所有统计与图表。')}</span>
        </span>
      </button>

      <button
        type='button'
        className={`reqm-check-card${effectiveReports ? ' is-checked' : ''}${hasFilters ? ' is-disabled' : ''}`}
        disabled={clearing || hasFilters}
        onClick={() => setClearReports(prev => !prev)}
      >
        <span className='reqm-check-box'>{effectiveReports ? '✓' : ''}</span>
        <span style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
          <span className='reqm-row' style={{ justifyContent: 'space-between' }}>
            <span style={{ fontSize: 13, fontWeight: 700 }}>{t('用量统计与报表')}</span>
            {data ? (
              <span className='reqm-sub fc-mono'>
                {t('{days} 天 · 累计 {tokens} Token', { days: data.reportDays, tokens: formatTokenCount(data.reportTokens) })}
              </span>
            ) : null}
          </span>
          <span className='reqm-sub'>
            {hasFilters
              ? t('当前处于筛选状态，不支持按筛选条件部分重置报表；清空筛选后可全量重置。')
              : t('清空报表模块中的历史 Token 消耗、热力图、缓存趋势与积分报表。不勾选即可在清理记录后完整保留全部报表。')}
          </span>
        </span>
      </button>

      <div className='reqm-card' style={{ background: 'var(--fc-block)', boxShadow: 'none' }}>
        <div className='reqm-sub'>{previewLine}</div>
        <div className='reqm-sub reqm-muted'>
          {t('数据库占用包含主文件与 WAL 文件；清理后可点击「压缩数据库」回收空闲空间。')}
        </div>
        {hint ? <div className='reqm-sub'>{hint}</div> : null}
      </div>

      {confirming ? (
        <div className='reqm-confirm-box'>
          <div>
            {t('确定对{scope}执行清理？', { scope })}
            {actionParts.length > 0 ? ` ${actionParts.join('、')}。` : ''}
            {' '}{t('此操作无法恢复。')}
          </div>
          <div className='reqm-row' style={{ justifyContent: 'flex-end' }}>
            <button type='button' className='fc-btn is-sm is-pill' disabled={clearing} onClick={() => setConfirming(false)}>
              {t('取消')}
            </button>
            <button type='button' className='fc-btn is-danger is-sm is-pill' disabled={clearing || !canClear} onClick={() => void executeClear()}>
              {clearing ? t('清理中…') : t('确认清理')}
            </button>
          </div>
        </div>
      ) : null}
    </BottomSheet>
  )
}

/* ─── 请求日志主抽屉 ───────────────────────────────────────── */

function mergeRows(previous: RequestRow[], next: RequestRow[]): RequestRow[] {
  const seen = new Set(previous.map(row => String(row.rowId ?? row.id ?? `${row.ts ?? ''}`)))
  const merged = [...previous]
  for (const row of next) {
    const key = String(row.rowId ?? row.id ?? `${row.ts ?? ''}`)
    if (seen.has(key)) continue
    seen.add(key)
    merged.push(row)
  }
  return merged
}

export function RequestsSheet({ onClose }: { onClose: () => void }) {
  const pricing = usePricingDisplay()
  const [filters, setFilters] = useState<RequestFilters>({ ...DEFAULT_REQUEST_FILTERS })
  const [range, setRange] = useState<RequestRange>(() => readSavedRange())
  const [custom, setCustom] = useState<RequestCustomDates>(() => readSavedCustomDates())
  const [runningOnly, setRunningOnly] = useState(false)
  const [pageSize, setPageSize] = useState(() => readSavedPageSize())
  const [filterOptions, setFilterOptions] = useState<RequestFilterOptions>({ models: [], providers: [], clients: [], apiKeys: [] })
  const [entries, setEntries] = useState<RequestRow[]>([])
  const [matchedTotal, setMatchedTotal] = useState(0)
  const [runningCount, setRunningCount] = useState(0)
  const [summary, setSummary] = useState<RequestSummary | null>(null)
  const [requestLogEnabled, setRequestLogEnabled] = useState(true)
  const [busy, setBusy] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [loadedOnce, setLoadedOnce] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [loadedAt, setLoadedAt] = useState(0)
  const [clock, setClock] = useState(() => Date.now())
  const [selected, setSelected] = useState<RequestRow | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [filterOpen, setFilterOpen] = useState(false)
  const [clearOpen, setClearOpen] = useState(false)
  const [timePickerOpen, setTimePickerOpen] = useState(false)
  const loadSeq = useRef(0)

  const currentState = (): RequestFilterState => ({ filters, range, custom, runningOnly })

  async function loadFilters() {
    try {
      const opts = await fetchRequestFilters()
      setFilterOptions({
        models: Array.isArray(opts?.models) ? opts.models : [],
        providers: Array.isArray(opts?.providers) ? opts.providers : [],
        clients: Array.isArray(opts?.clients) ? opts.clients : [],
        apiKeys: Array.isArray(opts?.apiKeys) ? opts.apiKeys : [],
      })
    } catch {
      /* 下拉选项读取失败时保持空清单，筛选仍可用 */
    }
  }

  useEffect(() => {
    void loadFilters()
  }, [])

  async function loadPage(opts?: {
    state?: RequestFilterState
    offset?: number
    limit?: number
    append?: boolean
    silent?: boolean
  }) {
    const state = opts?.state ?? currentState()
    const offset = opts?.offset ?? 0
    const limit = opts?.limit ?? pageSize
    const append = Boolean(opts?.append)
    const silent = Boolean(opts?.silent)
    const token = ++loadSeq.current
    if (append) setLoadingMore(true)
    else if (!silent) setBusy(true)
    try {
      const params = buildRequestListParams(state, { offset, limit, summary: 'facets' })
      const page = await fetchRequestsQuery(params)
      if (token !== loadSeq.current) return
      if (page?.currency || page?.exchangeRate) {
        syncPricingDisplay({ currency: page.currency, exchangeRate: page.exchangeRate })
      }
      const rows = Array.isArray(page?.entries) ? page.entries : []
      const matched = Number(page?.matched ?? page?.total ?? (append ? offset + rows.length : rows.length)) || 0
      setMatchedTotal(matched)
      setRunningCount(Number(page?.running) || 0)
      setSummary(normalizeRequestSummary(page?.summary))
      setRequestLogEnabled(page?.requestLogEnabled !== false)
      setEntries(prev => (append ? mergeRows(prev, rows) : rows))
      setLoadedAt(Date.now())
      setClock(Date.now())
      setLoadError('')
      setLoadedOnce(true)
    } catch (error) {
      if (token !== loadSeq.current) return
      if (!silent) {
        if (append) store.toast(errorText(error), 'danger')
        else setLoadError(errorText(error))
      }
    } finally {
      if (token === loadSeq.current) {
        if (append) setLoadingMore(false)
        else if (!silent) setBusy(false)
      }
    }
  }

  useEffect(() => {
    void loadPage({ state: { filters, range, custom, runningOnly }, offset: 0, limit: pageSize, append: false })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filters, range, custom, runningOnly, pageSize])

  const hasRunning = selected ? isRequestRunning(selected) : entries.some(isRequestRunning)
  useEffect(() => {
    if (!hasRunning) return
    const timer = window.setInterval(() => setClock(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [hasRunning])

  async function openDetail(row: RequestRow) {
    setSelected(row)
    setDetailLoading(true)
    try {
      const full = await fetchRequestDetail({ rowId: row.rowId, id: row.id, ts: row.ts })
      setSelected(prev => (prev && String(prev.rowId ?? prev.id) === String(row.rowId ?? row.id)
        ? { ...prev, ...full, detailsLoaded: true }
        : prev))
    } catch {
      /* 保留列表行里的基础字段 */
    } finally {
      setDetailLoading(false)
    }
  }

  async function refreshDetail(row: RequestRow) {
    try {
      const full = await fetchRequestDetail({ rowId: row.rowId, id: row.id, ts: row.ts })
      setSelected(prev => (prev && String(prev.rowId ?? prev.id) === String(row.rowId ?? row.id)
        ? { ...prev, ...full, detailsLoaded: true }
        : prev))
    } catch {
      /* ignore */
    }
  }

  function openTrace(row: RequestRow) {
    store.openSheet({
      kind: 'routing-trace',
      request: { id: row.id, ts: row.ts, model: row.model || row.clientModel },
      fromRequests: true,
    })
  }

  useEffect(() => {
    if (!selected || !isRequestRunning(selected)) return
    const row = selected
    const timer = window.setInterval(() => { void refreshDetail(row) }, 2000)
    return () => window.clearInterval(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected?.id, selected?.rowId, selected?.status])

  const statusTab = statusTabOf(filters, runningOnly)
  const drift = loadedAt > 0 ? Math.max(0, clock - loadedAt) : 0
  const hasMore = entries.length < matchedTotal
  const activeSourceCount = activeSourceFilterCount(filters)
  const sourceFiltersActive = hasActiveSourceFilters(filters)
  const hasAnyFilter = sourceFiltersActive || filters.status !== '' || runningOnly || range !== 'all'
  const rangeOptions = requestRangeOptions()
  const rangeLabel = rangeOptions.find(item => item.id === range)?.label || t('全部')
  const originOptions = requestOriginOptions()
  const eventOptions = requestEventOptions()
  const streamOptions = requestStreamOptions()
  const statusOptions = requestStatusOptions()

  const providerLabel = filters.provider
    ? filterOptions.providers?.find(item => item.id === filters.provider)?.label || providerDisplayName(filters.provider)
    : ''
  const clientLabel = filters.client !== ALL_CLIENTS
    ? (filters.client === UNKNOWN_CLIENT
        ? t('未记录客户端')
        : (filterOptions.clients || []).find(item => clientFilterValue(String(item.value ?? '')) === filters.client)?.label || filters.client)
    : ''
  const apiKeyLabel = filters.apiKey
    ? (filterOptions.apiKeys || []).find(item => String(item.value ?? '') === filters.apiKey)?.label || filters.apiKey
    : ''
  const originLabel = originOptions.find(item => item.id === filters.origin)?.label || ''
  const eventLabel = eventOptions.find(item => item.id === filters.event)?.label || ''
  const streamLabel = streamOptions.find(item => item.id === filters.stream)?.label || ''

  const activeChips: Array<{ key: string; label: string; clear: () => void }> = []
  if (filters.origin) activeChips.push({ key: 'origin', label: `${t('记录来源')}：${originLabel}`, clear: () => setFilters(prev => ({ ...prev, origin: '' })) })
  if (filters.client !== ALL_CLIENTS) activeChips.push({ key: 'client', label: `${t('来源软件')}：${clientLabel}`, clear: () => setFilters(prev => ({ ...prev, client: ALL_CLIENTS })) })
  if (filters.clientIp.trim()) activeChips.push({ key: 'clientIp', label: `${t('客户端 IP')}：${filters.clientIp.trim()}`, clear: () => setFilters(prev => ({ ...prev, clientIp: '' })) })
  if (filters.provider) activeChips.push({ key: 'provider', label: `${t('提供商')}：${providerLabel}`, clear: () => setFilters(prev => ({ ...prev, provider: '' })) })
  if (filters.model) activeChips.push({ key: 'model', label: `${t('模型')}：${filters.model}`, clear: () => setFilters(prev => ({ ...prev, model: '' })) })
  if (filters.apiKey) activeChips.push({ key: 'apiKey', label: `API Key：${apiKeyLabel}`, clear: () => setFilters(prev => ({ ...prev, apiKey: '' })) })
  if (filters.event) activeChips.push({ key: 'event', label: `${t('网关处理')}：${eventLabel}`, clear: () => setFilters(prev => ({ ...prev, event: '' })) })
  if (filters.stream) activeChips.push({ key: 'stream', label: `${t('传输方式')}：${streamLabel}`, clear: () => setFilters(prev => ({ ...prev, stream: '' })) })

  const resetAll = () => {
    setFilters({ ...DEFAULT_REQUEST_FILTERS })
    setRange('all')
    const nextCustom = defaultCustomDates()
    setCustom(nextCustom)
    saveCustomDates(nextCustom)
    setRunningOnly(false)
    saveRange('all')
  }

  const patchFilters = (patch: Partial<RequestFilters>) => {
    setFilters(prev => ({ ...prev, ...patch }))
  }

  const handleStatusTab = (tab: RequestStatusTab) => {
    const next = applyStatusTab(filters, tab)
    setFilters(next.filters)
    setRunningOnly(next.runningOnly)
  }

  const currentFilterParams = buildRequestFilterParams(filters, range, custom, runningOnly)
  const hasFilters = currentFilterParams.toString().length > 0

  const rowsToRender = entries.map((row, idx) => {
    const running = isRequestRunning(row)
    const displayRow = running ? withPhaseDrift(row, drift) : row
    return { row, displayRow, idx, running }
  })

  return (
    <>
      <BottomSheet
        open
        title={selected ? t('请求详情') : t('请求日志')}
        onClose={selected ? () => setSelected(null) : onClose}
        actions={
          selected ? (
            <button type='button' className='fc-btn is-sm is-pill' onClick={() => setSelected(null)}>
              {t('返回列表')}
            </button>
          ) : (
            <>
              <button
                type='button'
                className='fc-btn is-sm is-pill'
                disabled={busy}
                onClick={() => {
                  void loadFilters()
                  void loadPage({ state: currentState(), offset: 0, limit: pageSize, append: false })
                }}
              >
                {t('刷新')}
              </button>
              <button type='button' className='fc-btn is-danger is-sm is-pill' onClick={() => setClearOpen(true)}>
                {t('清理')}
              </button>
            </>
          )
        }
        fixedHeader={
          selected ? undefined : (
            <div className='reqm-stack' style={{ gap: 8 }}>
              <ConnectedButtonGroup
                options={statusOptions}
                value={statusTab}
                onChange={handleStatusTab}
              />
              <div className='reqm-scroll'>
                <button
                  type='button'
                  className={`reqm-chip${sourceFiltersActive ? ' is-active' : ''}`}
                  onClick={() => setFilterOpen(true)}
                >
                  <GlyphIcon name='filter' size={13} />
                  <span>{activeSourceCount > 0 ? `${t('筛选')} (${activeSourceCount})` : t('筛选')}</span>
                </button>
                <button
                  type='button'
                  className={`reqm-chip${range !== 'all' ? ' is-active' : ''}`}
                  onClick={() => setTimePickerOpen(true)}
                >
                  <GlyphIcon name='clock' size={13} />
                  <span>{rangeLabel}</span>
                </button>
                {hasAnyFilter ? (
                  <button type='button' className='reqm-chip' onClick={resetAll}>
                    {t('重置')}
                  </button>
                ) : null}
              </div>
              <RequestSummaryBar
                summary={summary}
                filters={filters}
                runningOnly={runningOnly}
                onToggleStatusError={active => {
                  const next = applyStatusTab(filters, active ? 'all' : 'error')
                  setFilters(next.filters)
                  setRunningOnly(next.runningOnly)
                }}
                onPatch={patchFilters}
              />
              {activeChips.length > 0 ? (
                <div className='reqm-scroll'>
                  {activeChips.map(chip => (
                    <span key={chip.key} className='reqm-chip is-active' style={{ cursor: 'default' }}>
                      <span>{chip.label}</span>
                      <button
                        type='button'
                        className='reqm-chip-x'
                        aria-label={t('清除筛选')}
                        onClick={chip.clear}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              ) : null}
              <div className='reqm-row' style={{ justifyContent: 'space-between' }}>
                <span className='reqm-sub'>
                  {matchedTotal > entries.length
                    ? t('已加载 {loaded} / 共 {total} 条', { loaded: entries.length, total: matchedTotal })
                    : t('共 {n} 条记录', { n: matchedTotal })}
                </span>
                <span className='reqm-sub'>
                  {busy ? t('加载中…') : runningCount > 0 ? t(' · {n} 进行中', { n: runningCount }) : ''}
                </span>
              </div>
            </div>
          )
        }
      >
        {selected ? (
          <RequestDetailView
            row={selected}
            loadingDetail={detailLoading}
            onBack={() => setSelected(null)}
            onOpenTrace={() => openTrace(selected)}
            onRefresh={() => { void refreshDetail(selected) }}
            onListChanged={() => {
              void loadPage({ state: currentState(), offset: 0, limit: pageSize, append: false, silent: true })
              void refreshDetail(selected)
            }}
            clock={clock}
          />
        ) : (
          <div className='reqm-stack'>
            {loadError ? (
              <div className='reqm-err-banner'>
                <div>{loadError}</div>
                <div style={{ marginTop: 8 }}>
                  <button
                    type='button'
                    className='fc-btn is-sm is-pill'
                    onClick={() => void loadPage({ state: currentState(), offset: 0, limit: pageSize, append: false })}
                  >
                    {t('重试')}
                  </button>
                </div>
              </div>
            ) : null}
            {!requestLogEnabled && loadedOnce ? (
              <div className='reqm-card' style={{ background: 'var(--fc-warning-soft)' }}>
                <span className='reqm-sub'>
                  {t('当前已关闭请求日志明细记录，新转发的请求不再写入此处；按天报表、限流与 Key 用量仍正常统计。')}
                </span>
              </div>
            ) : null}
            {!loadError && entries.length === 0 ? (
              <EmptyBlock
                icon='activity'
                title={busy ? t('加载中…') : !loadedOnce ? t('加载中…') : requestLogEnabled
                  ? t('暂无请求日志，网关还没有转发过请求')
                  : t('当前已关闭请求日志明细记录，暂无历史请求记录')}
                description={!busy && hasFilters ? t('没有符合筛选条件的请求') : undefined}
              />
            ) : null}
            {rowsToRender.map(({ row, displayRow, idx, running }) => {
              const ok = isRequestOk(row)
              const proto = describeRequestProtocol(row.clientProtocol, row.upstreamProtocol, undefined, {
                provider: row.provider,
                isStream: row.isStream,
              })
              const streamLabelRow = row.isStream === true ? t('流式') : row.isStream === false ? t('非流式') : ''
              const heavyRetry = (Number(row.attempts) || 1) > 1 || Number(row.internalRetries) > 0
              const sensitiveCount = Number(row.sensitiveHitCount) || 0
              const privacyCount = Number(row.privacyHitCount) || 0
              return (
                <RecordCard key={String(row.rowId ?? row.id ?? `${row.ts ?? ''}-${idx}`)} onClick={() => void openDetail(row)}>
                  <div className='reqm-row' style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
                    <span
                      className='fc-mono'
                      style={{ fontSize: 13.5, fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                    >
                      {row.model || row.clientModel || t('未知模型')}
                    </span>
                    <div className='reqm-row' style={{ flexShrink: 0 }}>
                      {row.id ? (
                        <button
                          type='button'
                          className='fc-btn is-tonal is-sm is-pill'
                          onClick={event => {
                            event.stopPropagation()
                            openTrace(row)
                          }}
                        >
                          {t('执行追踪')}
                        </button>
                      ) : null}
                      {running ? (
                        <PhaseBadge row={displayRow} />
                      ) : (
                        <TonalChip tone={ok ? 'success' : 'danger'}>
                          {row.status ? `HTTP ${row.status}` : t('失败')}
                        </TonalChip>
                      )}
                    </div>
                  </div>
                  {(proto.mainLabel || streamLabelRow) ? (
                    <div className='fc-mono reqm-sub' style={{ display: 'flex', flexDirection: 'column', gap: 1, fontSize: 11.5 }}>
                      <span>
                        {proto.mainLabel || ''}
                        {proto.mainLabel && streamLabelRow ? ' · ' : ''}
                        {streamLabelRow}
                      </span>
                      {proto.subLabel ? <span className='reqm-muted'>→ {proto.subLabel}</span> : null}
                    </div>
                  ) : null}
                  <div className='reqm-row' style={{ justifyContent: 'space-between', fontSize: 12 }}>
                    <span className='reqm-sub' style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {providerDisplayName(row.provider, row.providerLabel)}
                      {row.accountName ? ` · ${row.accountName}` : ''}
                    </span>
                    <span className='fc-mono reqm-sub'>
                      {row.costUsd !== null && row.costUsd !== undefined ? `${formatCost(row.costUsd, pricing.currency, pricing.exchangeRate)} · ` : ''}
                      {formatDuration(row.durationMs)} · {formatCompact(row.totalTokens)} T
                      {(() => {
                        const state = resolveStreamState(row)
                        if (state === 'non_stream' || isRequestRunning(row) || !isRequestOk(row)) return null
                        const speed = measureRequestSpeed(row).text
                        return speed ? ` · ${speed}` : null
                      })()}
                    </span>
                  </div>
                  <div className='reqm-wrap' style={{ fontSize: 11.5 }}>
                    {row.origin === 'local_direct' ? <TonalChip tone='primary'>{t('本机直连')}</TonalChip> : null}
                    {heavyRetry ? <TonalChip tone='warning'>{t('重试 {n}', { n: row.attempts || row.internalRetries || 2 })}</TonalChip> : null}
                    {(row.hasSensitiveHits || sensitiveCount > 0) ? (
                      <TonalChip>{sensitiveCount > 0 ? `${t('替换')} ${sensitiveCount}` : t('替换')}</TonalChip>
                    ) : null}
                    {(row.hasPrivacyHits || privacyCount > 0) ? (
                      <TonalChip tone='danger'>{privacyCount > 0 ? `${t('脱敏/拦截')} ${privacyCount}` : t('脱敏/拦截')}</TonalChip>
                    ) : null}
                    {row.clientIp ? <span className='reqm-sub fc-mono'>{row.clientIp}</span> : null}
                    {row.apiKeyName ? <span className='reqm-sub'>{row.apiKeyName}</span> : null}
                  </div>
                  {row.error ? (
                    <div
                      style={{
                        fontSize: 12,
                        color: 'var(--fc-danger)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {row.error}
                    </div>
                  ) : null}
                </RecordCard>
              )
            })}
            {hasMore ? (
              <button
                type='button'
                className='fc-btn is-tonal is-full'
                disabled={loadingMore}
                onClick={() => void loadPage({ state: currentState(), offset: entries.length, limit: pageSize, append: true })}
              >
                {loadingMore
                  ? t('加载中…')
                  : `${t('加载更多')}（${matchedTotal - entries.length}）`}
              </button>
            ) : null}
          </div>
        )}
      </BottomSheet>

      {!selected && filterOpen ? (
        <RequestsFilterSheet
          value={{ filters, range, custom, runningOnly }}
          options={filterOptions}
          pageSize={pageSize}
          onClose={() => setFilterOpen(false)}
          onApply={next => {
            saveRange(next.range)
            saveCustomDates(next.custom)
            savePageSize(next.pageSize)
            setPageSize(next.pageSize)
            setFilters(next.filters)
            setRange(next.range)
            setCustom(next.custom)
            setRunningOnly(next.runningOnly)
            setFilterOpen(false)
          }}
        />
      ) : null}

      {!selected && clearOpen ? (
        <ClearRequestsSheet
          state={{ filters, range, custom, runningOnly }}
          hasFilters={hasFilters}
          onClose={() => setClearOpen(false)}
          onCleared={() => {
            setClearOpen(false)
            setSelected(null)
            setEntries([])
            setMatchedTotal(0)
            setSummary(null)
            void loadFilters()
            void loadPage({ state: currentState(), offset: 0, limit: pageSize, append: false })
          }}
        />
      ) : null}

      <PickerSheet
        open={timePickerOpen && !selected}
        title={t('时间范围')}
        options={rangeOptions.map(item => ({ value: item.id, label: item.label }))}
        value={range}
        onSelect={v => {
          const next = v as RequestRange
          saveRange(next)
          setRange(next)
          setTimePickerOpen(false)
          if (next === 'custom') setFilterOpen(true)
        }}
        onClose={() => setTimePickerOpen(false)}
      />
    </>
  )
}
