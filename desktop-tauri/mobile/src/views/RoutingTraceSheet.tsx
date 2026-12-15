import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import {
  fetchRoutingReplays,
  fetchRoutingSticky,
  fetchRoutingTraceRequest,
  type RoutingReplayPage,
  type StickyEntry,
  type TraceRow,
} from '../core/api-routing'
import { formatDateTime, providerDisplayName } from '../core/format'
import { t } from '../core/i18n'
import {
  errorText,
  execAccounts,
  execAttemptName,
  execCarrier,
  execScopeLabel,
  execTiming,
  formatTraceDuration,
  formatTraceTokens,
  isTraceCancelled,
  isTraceRunning,
  isTraceSuccess,
  prioritySummaryText,
  providerScopeLabel,
  requestClientLabel,
  requestKey,
  requestModel,
  requestRewrite,
  requestStateLabel,
  stickyLabel,
  strategyLabel,
  traceCandidates,
  tracePhase,
  type ProviderNamer,
} from '../core/routing-exec'
import { BottomSheet, EmptyBlock, RecordCard, SegmentedControl, TonalChip } from '../ui/components'
import { GlyphIcon } from '../ui/icons'

const PAGE_SIZE = 30
const providerName: ProviderNamer = (id, label) =>
  label || (id ? providerDisplayName(id) : t('提供商未记录'))

function stateTone(row: TraceRow): 'neutral' | 'primary' | 'success' | 'warning' | 'danger' {
  if (isTraceRunning(row)) return 'primary'
  if (isTraceCancelled(row)) return 'warning'
  return isTraceSuccess(row) ? 'success' : 'danger'
}

function chipToneForExec(tone: 'accent' | 'fail' | 'muted'): 'primary' | 'danger' | 'neutral' {
  return tone === 'accent' ? 'primary' : tone === 'fail' ? 'danger' : 'neutral'
}

function chipToneForTiming(tone: 'accent' | 'fail' | 'muted'): 'primary' | 'danger' | 'neutral' {
  return tone === 'accent' ? 'primary' : tone === 'fail' ? 'danger' : 'neutral'
}

const segmentColor: Record<string, string> = {
  wait: 'var(--fc-warning)',
  frame: 'var(--fc-primary)',
  stream: 'var(--fc-success)',
  fail: 'var(--fc-danger)',
}

function DetailRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: '88px minmax(0, 1fr)',
        gap: 8,
        fontSize: 12.5,
        lineHeight: 1.5,
      }}
    >
      <span style={{ color: 'var(--fc-text-secondary)' }}>{label}</span>
      <span style={{ minWidth: 0, wordBreak: 'break-word' }}>{children}</span>
    </div>
  )
}

function AttemptBar({
  row,
  timing,
  multi,
  scale,
}: {
  row: TraceRow
  timing: ReturnType<typeof execTiming>['timings'][number]
  multi: boolean
  scale: number
}) {
  const { attempt, segments } = timing
  const info = [
    multi ? `${t('本次用时')} ${formatTraceDuration(timing.duration)}` : '',
    `${t('响应到达')} ${timing.response == null ? '—' : `+${formatTraceDuration(timing.response)}`}`,
    attempt.retries?.length ? `${t('同账号内部重试')} ${attempt.retries.length}` : '',
  ].filter(Boolean).join(' · ')
  const ownerLabel = attempt.parallelBatch
    ? `${attempt.parallelBatch} · ${execAttemptName(attempt, t)}`
    : execAttemptName(attempt, t)
  const showNotice = (!multi || attempt.parallelOutcome === 'cancelled') && attempt.notice
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, padding: '8px 0', borderTop: '1px solid var(--fc-divider)' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <span style={{ fontSize: 12.5, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {ownerLabel}
        </span>
        <TonalChip tone={chipToneForTiming(timing.tone)}>{timing.label}</TonalChip>
      </div>
      {segments.length ? (
        <div
          role='img'
          aria-label={segments.map(segment => segment.label).join(' · ')}
          style={{
            position: 'relative',
            height: 8,
            borderRadius: 4,
            overflow: 'hidden',
            background: 'var(--fc-inset)',
          }}
        >
          {segments.map((segment, index) => (
            <span
              key={index}
              title={segment.label}
              style={{
                position: 'absolute',
                top: 0,
                bottom: 0,
                left: `${(segment.start / scale) * 100}%`,
                width: `${Math.max(1, ((segment.end - segment.start) / scale) * 100)}%`,
                background: segmentColor[segment.tone] || 'var(--fc-primary)',
              }}
            />
          ))}
        </div>
      ) : null}
      <span style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)' }}>{info}</span>
      {showNotice ? (
        <span style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)' }}>{errorText(attempt.notice)}</span>
      ) : null}
      {attempt.error ? (
        <span style={{ fontSize: 11.5, color: 'var(--fc-danger)', wordBreak: 'break-word' }}>
          {errorText(attempt.error, 280)}
        </span>
      ) : null}
      {!multi && row.phase && isTraceRunning(row) ? (
        <span style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>{tracePhase(row.phase, t)}</span>
      ) : null}
    </div>
  )
}

function StickyBindingNote({ row }: { row: TraceRow }) {
  const stickyId = row.route?.stickyId
  const [entries, setEntries] = useState<StickyEntry[] | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!stickyId) {
      setEntries(null)
      setFailed(false)
      return
    }
    let alive = true
    setEntries(null)
    setFailed(false)
    void fetchRoutingSticky(row.model)
      .then(result => {
        if (alive) setEntries(result.entries || [])
      })
      .catch(() => {
        if (alive) {
          setEntries([])
          setFailed(true)
        }
      })
    return () => {
      alive = false
    }
  }, [stickyId, row.model])
  if (!stickyId) return null
  const entry = entries?.find(item => item.id === stickyId)
  const text = entry
    ? t('这条请求对应的会话当前仍绑定到「{account}」。', { account: entry.accountName })
    : entries === null && !failed
      ? t('正在读取会话绑定…')
      : t('这条会话已解除或过期，不再有活跃绑定。')
  return (
    <div
      className='fc-inner-block'
      style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: 'var(--fc-text-secondary)' }}
    >
      <GlyphIcon name='link' size={14} />
      <span style={{ minWidth: 0, flex: 1 }}>{text}</span>
    </div>
  )
}

function TraceDetail({
  row,
  now,
  loading,
  error,
  onBack,
  onRetry,
}: {
  row: TraceRow | null
  now: number
  loading: boolean
  error: string
  onBack: () => void
  onRetry: () => void
}) {
  if (loading && !row) {
    return <EmptyBlock icon='activity' title={t('加载中…')} />
  }
  if (!row) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <button type='button' className='fc-btn is-tonal is-sm is-pill' onClick={onBack}>
          {t('返回列表')}
        </button>
        {error ? (
          <EmptyBlock
            icon='alert'
            title={t('加载失败')}
            description={error}
            action={
              <button type='button' className='fc-btn is-tonal is-sm' onClick={onRetry}>
                {t('重试')}
              </button>
            }
          />
        ) : (
          <EmptyBlock icon='route' title={t('这条请求没有保存路由决策')} />
        )}
      </div>
    )
  }
  const carrier = execCarrier(row, t, providerName)
  const accounts = execAccounts(row, t, providerName)
  const timing = execTiming(row, now, t)
  const rewrite = requestRewrite(row, t)
  const model = requestModel(row, t)
  const running = isTraceRunning(row)
  const success = isTraceSuccess(row)
  const cancelled = isTraceCancelled(row)
  const failed = !running && !success && !cancelled
  const attempts = row.attempts ?? timing.timings.length
  const recorded = timing.timings.filter(item => !item.attempt.inferred).length
  const multi = Math.max(attempts, timing.timings.length) > 1
  const route = row.route
  const snapshot = route?.configSnapshot
  const traceStrategy = snapshot?.strategy || route?.strategy
  const traceSticky = snapshot?.sticky || route?.sticky
  const tracePriority = snapshot?.priority || route?.priority
  const candidates = traceCandidates(row)
  const savedCandidates = (route?.ordered?.length || 0) + (route?.blocked?.length || 0)
  const recordedCandidates = (route?.orderedTotal ?? route?.ordered?.length ?? 0)
    + (route?.blockedTotal ?? route?.blocked?.length ?? 0)
  const partial = savedCandidates < recordedCandidates
  const metrics = [
    `${running ? t('已用时') : t('总耗时')} ${formatTraceDuration(timing.total)}`,
    `${t('首帧')} ${formatTraceDuration(timing.firstFrame)}`,
    `${t('输出')} ${row.completionTokens == null ? '—' : `${formatTraceTokens(row.completionTokens, t)} tokens`}`,
  ]
  if (row.completionTokens == null && row.totalTokens != null) {
    metrics.push(t('总计 {n} tokens', { n: formatTraceTokens(row.totalTokens, t) }))
  }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <button type='button' className='fc-btn is-tonal is-sm is-pill' onClick={onBack}>
          {t('返回列表')}
        </button>
        {loading ? <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>{t('加载中…')}</span> : null}
      </div>
      {error ? (
        <div style={{ fontSize: 12, color: 'var(--fc-danger)', wordBreak: 'break-word' }}>
          {error}{' '}
          <button type='button' className='fc-btn is-sm is-pill' onClick={onRetry}>
            {t('重试')}
          </button>
        </div>
      ) : null}

      <section className='fc-inner-block' style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <span className='fc-mono' style={{ fontSize: 15, fontWeight: 700, minWidth: 0, wordBreak: 'break-all' }}>
            {model}
          </span>
          <TonalChip tone={stateTone(row)}>{requestStateLabel(row, t)}</TonalChip>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--fc-text-secondary)' }}>
          <span>{requestClientLabel(row, t)}</span>
          <span>·</span>
          <span>{formatDateTime(row.ts)}</span>
          {row.status ? (
            <>
              <span>·</span>
              <span className='fc-mono'>HTTP {row.status}</span>
            </>
          ) : null}
          {row.durationMs != null ? (
            <>
              <span>·</span>
              <span>{formatTraceDuration(row.durationMs)}</span>
            </>
          ) : null}
        </div>
        {route ? (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {route.stickyHit ? <TonalChip tone='success'>{t('命中会话粘滞')}</TonalChip> : null}
            <TonalChip tone='neutral'>
              {t('会话粘滞')} · {stickyLabel(traceSticky, t)}
            </TonalChip>
            {route.strategy ? <TonalChip tone='neutral'>{strategyLabel(route.strategy, t)}</TonalChip> : null}
          </div>
        ) : null}
        {row.error ? (
          <div style={{ fontSize: 12, color: 'var(--fc-danger)', whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
            {errorText(row.error, 600)}
          </div>
        ) : null}
        {route?.sessionId || route?.stickyId ? (
          <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', wordBreak: 'break-all' }}>
            {t('会话')}：<span className='fc-mono'>{route.sessionId || route.stickyId}</span>
            {route.sessionSource ? ` · ${route.sessionSource}` : ''}
            {route.stickyHit != null ? ` · ${t('粘性命中')} ${route.stickyHit ? t('是') : t('否')}` : ''}
          </div>
        ) : null}
      </section>

      <StickyBindingNote row={row} />

      {rewrite ? (
        <section className='fc-inner-block' style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
            <GlyphIcon name='route' size={15} />
            <b style={{ fontSize: 13 }}>{t('模型改写')}</b>
            <TonalChip tone={rewrite.kind === 'vision' ? 'warning' : rewrite.kind === 'title' ? 'neutral' : 'primary'}>
              {rewrite.label}
            </TonalChip>
            <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>{rewrite.detail}</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 12 }}>
            <div className='fc-inner-block' style={{ flex: 1, minWidth: 120, padding: '8px 10px' }}>
              <div style={{ fontSize: 10.5, color: 'var(--fc-text-secondary)' }}>{t('客户端模型')}</div>
              <div className='fc-mono' style={{ fontWeight: 700, wordBreak: 'break-all' }}>{rewrite.from}</div>
            </div>
            <GlyphIcon name='chevron-right' size={14} />
            <div className='fc-inner-block' style={{ flex: 1, minWidth: 120, padding: '8px 10px', outline: '1px solid var(--fc-primary)' }}>
              <div style={{ fontSize: 10.5, color: 'var(--fc-text-secondary)' }}>{t('实际使用')}</div>
              <div className='fc-mono' style={{ fontWeight: 700, wordBreak: 'break-all' }}>{rewrite.to}</div>
            </div>
          </div>
        </section>
      ) : null}

      <section
        className='fc-inner-block'
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 4,
          border: failed ? '1px solid var(--fc-danger)' : '1px solid var(--fc-divider)',
        }}
      >
        <span style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)', fontWeight: 600 }}>{carrier.label}</span>
        <span style={{ fontSize: 15, fontWeight: 700, wordBreak: 'break-word' }}>{carrier.name}</span>
        <span style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)', whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
          {carrier.reason}
        </span>
      </section>

      <section className='fc-inner-block' style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
          <b style={{ fontSize: 13.5 }}>{t('执行耗时')}</b>
          <span style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)' }}>{metrics.join(' · ')}</span>
        </div>
        <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>{t('时间线')}</div>
        {timing.timings.map(timingItem => (
          <AttemptBar
            key={timingItem.attempt.index}
            row={row}
            timing={timingItem}
            multi={multi}
            scale={timing.scale}
          />
        ))}
        {!timing.timings.length ? (
          <p style={{ margin: 0, fontSize: 12, color: 'var(--fc-text-secondary)' }}>
            {t('响应到达')} {formatTraceDuration(timing.response)} · {t('没有保存调用明细')}
          </p>
        ) : null}
        {attempts > recorded ? (
          <p style={{ margin: 0, fontSize: 11.5, color: 'var(--fc-text-secondary)' }}>
            {t('共尝试 {total} 次，保存了 {saved} 条明细', { total: attempts, saved: recorded })}
          </p>
        ) : null}
      </section>

      <section className='fc-inner-block' style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <b style={{ fontSize: 13.5 }}>{t('候选账号')}</b>
          <span style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)' }}>
            {t('已保存 {n} 个候选', { n: candidates.length })}
          </span>
        </div>
        {accounts.length ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {accounts.map(item => (
              <div
                key={item.key}
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 4,
                  padding: '8px 10px',
                  borderRadius: 'var(--fc-r-md)',
                  background: item.current ? 'var(--fc-primary-soft)' : 'var(--fc-card)',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 700, wordBreak: 'break-word' }}>{item.name}</div>
                    <div style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)' }}>
                      {item.provider}
                      {item.model && item.model !== model ? ` · ${item.model}` : ''}
                    </div>
                  </div>
                  <TonalChip tone={chipToneForExec(item.tone)}>{item.label}</TonalChip>
                </div>
                <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <span style={{ fontWeight: 600, color: item.current ? 'var(--fc-primary)' : 'var(--fc-text-secondary)' }}>
                    {item.current ? t('最终命中') : t('淘汰原因')}
                  </span>
                  <span style={{ minWidth: 0, flex: 1, wordBreak: 'break-word' }}>{item.reason}</span>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <p style={{ margin: 0, fontSize: 12, color: 'var(--fc-text-secondary)' }}>
            {carrier.last ? t('没有保存其他候选信息') : t('没有保存调用明细')}
          </p>
        )}
        {partial ? (
          <p style={{ margin: 0, fontSize: 11.5, color: 'var(--fc-warning)' }}>
            {t('候选快照仅保存部分记录，未保存的账号无法回放')}
          </p>
        ) : null}
      </section>

      {route ? (
        <section className='fc-inner-block' style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <b style={{ fontSize: 13.5 }}>{t('当时配置')}</b>
          <DetailRow label={t('配置范围')}>{execScopeLabel(row, t)}</DetailRow>
          <DetailRow label={t('选路方式')}>
            {traceStrategy
              ? snapshot?.groupId && traceStrategy === 'provider'
                ? t('成员内轮询')
                : strategyLabel(traceStrategy, t)
              : t('未记录')}
          </DetailRow>
          <DetailRow label={t('会话粘滞')}>{traceSticky ? stickyLabel(traceSticky, t) : t('未记录')}</DetailRow>
          {tracePriority || traceSticky ? (
            <DetailRow label={t('生效优先级')}>{prioritySummaryText(tracePriority, traceSticky, t)}</DetailRow>
          ) : null}
          {snapshot?.providerScope ? (
            <DetailRow label={t('提供商范围')}>{providerScopeLabel(snapshot.providerScope, t)}</DetailRow>
          ) : null}
          {route.parallel?.enabled ? (
            <DetailRow label={t('并发请求')}>
              {t('{n} 路 · 补位 {m}', {
                n: route.parallel.concurrency ?? 2,
                m: route.parallel.refillAttempts ?? 0,
              })}
            </DetailRow>
          ) : null}
          {route.localQueueWaitMs ? (
            <DetailRow label={t('本地排队')}>
              {route.localQueueReason ? `${route.localQueueReason} · ` : ''}
              {formatTraceDuration(route.localQueueWaitMs)}
            </DetailRow>
          ) : null}
          {row.upstreamModel ? (
            <DetailRow label={t('上游模型')}>
              <span className='fc-mono'>{row.upstreamModel}</span>
            </DetailRow>
          ) : null}
          {route.sessionId || route.stickyId ? (
            <DetailRow label={t('会话')}>
              <span className='fc-mono' style={{ wordBreak: 'break-all' }}>{route.sessionId || route.stickyId}</span>
            </DetailRow>
          ) : null}
          {route.sessionSource ? <DetailRow label={t('会话来源')}>{route.sessionSource}</DetailRow> : null}
          {route.stickyHit != null ? (
            <DetailRow label={t('粘性命中')}>{route.stickyHit ? t('是') : t('否')}</DetailRow>
          ) : null}
          {snapshot?.members?.length ? (
            <div style={{ marginTop: 4 }}>
              <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
                {t('成员模型')} · {snapshot.members.length}
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                {snapshot.members.map(member => (
                  <div key={member.id} style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)', wordBreak: 'break-word' }}>
                    <code>{member.model}</code> · {providerDisplayName(member.provider)} ·{' '}
                    {member.included ? t('参与本路由') : t('未参与本路由')} · {t('{n} 个账号', { n: member.accountCount })}
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </section>
      ) : (
        <EmptyBlock icon='route' title={t('这条请求没有保存路由决策')} />
      )}
    </div>
  )
}

export function RoutingTraceSheet({
  onClose,
  initial,
}: {
  onClose: () => void
  initial?: { id?: string; ts?: number; model?: string }
}) {
  const [view, setView] = useState<'list' | 'detail'>(initial ? 'detail' : 'list')
  const [entries, setEntries] = useState<TraceRow[]>([])
  const [matched, setMatched] = useState(0)
  const [offset, setOffset] = useState(0)
  const [status, setStatus] = useState<'all' | 'error' | 'sticky'>('all')
  const [modelInput, setModelInput] = useState(initial?.model || '')
  const [appliedModel, setAppliedModel] = useState('')
  const [listLoading, setListLoading] = useState(!initial)
  const [listError, setListError] = useState('')
  const [listNonce, setListNonce] = useState(0)
  const [selected, setSelected] = useState<TraceRow | null>(null)
  const [detailLoading, setDetailLoading] = useState(Boolean(initial))
  const [detailError, setDetailError] = useState('')
  const [detailNonce, setDetailNonce] = useState(0)
  const [now, setNow] = useState(() => Date.now())
  const detailSeq = useRef(0)

  useEffect(() => {
    if (!initial) return
    let alive = true
    const seq = ++detailSeq.current
    setDetailLoading(true)
    setDetailError('')
    if (!initial.id) {
      setSelected(null)
      setDetailLoading(false)
      return () => {
        alive = false
      }
    }
    void fetchRoutingTraceRequest({ id: initial.id, ts: initial.ts })
      .then(row => {
        if (alive && seq === detailSeq.current) setSelected(row)
      })
      .catch(err => {
        if (alive && seq === detailSeq.current) {
          setSelected(null)
          setDetailError(err instanceof Error ? err.message : t('加载失败'))
        }
      })
      .finally(() => {
        if (alive && seq === detailSeq.current) setDetailLoading(false)
      })
    return () => {
      alive = false
    }
  }, [initial, detailNonce])

  useEffect(() => {
    if (view !== 'list') return
    let alive = true
    setListLoading(true)
    setListError('')
    void fetchRoutingReplays({ model: appliedModel || undefined, offset, limit: PAGE_SIZE, status: status === 'all' ? undefined : status })
      .then((page: RoutingReplayPage) => {
        if (!alive) return
        if (page.available === false) {
          setListError(t('请求记录数据库不可用'))
          setEntries([])
          setMatched(0)
          return
        }
        setEntries(page.entries || [])
        setMatched(page.matched ?? 0)
      })
      .catch(err => {
        if (alive) {
          setListError(err instanceof Error ? err.message : t('加载失败'))
          setEntries([])
        }
      })
      .finally(() => {
        if (alive) setListLoading(false)
      })
    return () => {
      alive = false
    }
  }, [view, appliedModel, offset, status, listNonce])

  useEffect(() => {
    if (view !== 'detail' || !selected || !isTraceRunning(selected)) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [view, selected])

  const openDetail = useCallback(async (row: TraceRow) => {
    setSelected(row)
    setView('detail')
    setDetailError('')
    setDetailLoading(false)
    if (!row.id) return
    const seq = ++detailSeq.current
    setDetailLoading(true)
    try {
      const fresh = await fetchRoutingTraceRequest({ id: row.id, ts: row.ts })
      if (seq === detailSeq.current) setSelected(fresh)
    } catch {
      /* 回放行已带完整快照，刷新失败时保留原行 */
    } finally {
      if (seq === detailSeq.current) setDetailLoading(false)
    }
  }, [])

  const applyModelFilter = () => {
    setOffset(0)
    setAppliedModel(modelInput.trim())
    setListNonce(value => value + 1)
  }

  const page = Math.floor(offset / PAGE_SIZE) + 1
  const pages = Math.max(1, Math.ceil(matched / PAGE_SIZE))
  const detailTitle = view === 'list' ? t('路由回放与执行追踪') : t('执行追踪')

  return (
    <BottomSheet
      open
      title={detailTitle}
      onClose={onClose}
      actions={
        <button
          type='button'
          className='fc-btn is-tonal is-sm is-pill'
          onClick={() => {
            if (view === 'detail') {
              setView('list')
              setListNonce(value => value + 1)
            } else {
              setListNonce(value => value + 1)
            }
          }}
        >
          {t('刷新')}
        </button>
      }
    >
      {view === 'detail' ? (
        <TraceDetail
          row={selected}
          now={now}
          loading={detailLoading}
          error={detailError}
          onBack={() => {
            setView('list')
            setDetailNonce(value => value + 1)
          }}
          onRetry={() => {
            if (initial) setDetailNonce(value => value + 1)
            else if (selected) void openDetail(selected)
          }}
        />
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ display: 'flex', gap: 8 }}>
            <input
              type='text'
              className='fc-input fc-mono'
              style={{ height: 40, minWidth: 0, flex: 1 }}
              value={modelInput}
              onChange={event => setModelInput(event.target.value)}
              onKeyDown={event => {
                if (event.key === 'Enter') applyModelFilter()
              }}
              placeholder={t('按模型筛选')}
            />
            <button
              type='button'
              className='fc-btn is-primary is-sm'
              style={{ height: 40, flex: 'none' }}
              onClick={applyModelFilter}
            >
              {t('搜索')}
            </button>
          </div>
          <SegmentedControl<'all' | 'error' | 'sticky'>
            value={status}
            onChange={next => {
              setStatus(next)
              setOffset(0)
            }}
            options={[
              { id: 'all', label: t('全部') },
              { id: 'error', label: t('失败') },
              { id: 'sticky', label: t('粘性命中') },
            ]}
          />
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 12, color: 'var(--fc-text-secondary)' }}>
            <span>{t('共 {n} 条路由回放', { n: matched })}</span>
            {listLoading ? <span>{t('加载中…')}</span> : null}
          </div>
          {listError ? (
            <div className='fc-inner-block' style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, color: 'var(--fc-danger)', fontSize: 12.5 }}>
              <span style={{ wordBreak: 'break-word' }}>{listError}</span>
              <button type='button' className='fc-btn is-tonal is-sm is-pill' onClick={() => setListNonce(value => value + 1)}>
                {t('重试')}
              </button>
            </div>
          ) : null}
          {!listError && !listLoading && entries.length === 0 ? (
            <EmptyBlock
              icon='route'
              title={status === 'all' && !appliedModel ? t('暂无路由回放记录') : t('当前筛选下没有匹配的路由回放')}
            />
          ) : null}
          {entries.map((row, index) => {
            const tone = stateTone(row)
            return (
              <RecordCard key={`${requestKey(row)}-${index}`} onClick={() => void openDetail(row)}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span className='fc-mono' style={{ fontSize: 13.5, fontWeight: 700, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {requestModel(row, t)}
                  </span>
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                    {row.route?.stickyHit ? <TonalChip tone='success'>{t('命中会话粘滞')}</TonalChip> : null}
                    <TonalChip tone={tone}>{isTraceRunning(row) ? requestStateLabel(row, t) : row.status ? `HTTP ${row.status}` : requestStateLabel(row, t)}</TonalChip>
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, fontSize: 12, color: 'var(--fc-text-secondary)' }}>
                  <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {row.accountName || row.providerLabel || row.provider || '—'}
                    {row.attempts && row.attempts > 1 ? ` · ${row.attempts} ×` : ''}
                  </span>
                  <span className='fc-mono' style={{ flexShrink: 0 }}>
                    {formatDateTime(row.ts)} · {formatTraceDuration(row.durationMs)}
                  </span>
                </div>
                {row.error ? (
                  <div style={{ fontSize: 12, color: 'var(--fc-danger)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {errorText(row.error, 120)}
                  </div>
                ) : null}
              </RecordCard>
            )
          })}
          {matched > PAGE_SIZE ? (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <button
                type='button'
                className='fc-btn is-tonal is-sm is-pill'
                disabled={listLoading || offset === 0}
                onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
              >
                {t('上一页')}
              </button>
              <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>{page} / {pages}</span>
              <button
                type='button'
                className='fc-btn is-tonal is-sm is-pill'
                disabled={listLoading || offset + PAGE_SIZE >= matched}
                onClick={() => setOffset(offset + PAGE_SIZE)}
              >
                {t('下一页')}
              </button>
            </div>
          ) : null}
        </div>
      )}
    </BottomSheet>
  )
}
