import { useCallback, useEffect, useMemo, useState } from 'react'
import { fetchReportCredits, fetchReportSourceDetail, fetchReportSummary } from '../core/api-report'
import { formatCompact, formatNumber, providerDisplayName } from '../core/format'
import { t } from '../core/i18n'
import { formatCost, usePricingDisplay, syncPricingDisplay } from '../core/pricing'
import { serverIdentity } from '../core/servers'
import { useStore } from '../core/store'
import {
  applyMergeRules,
  buildDayHeatmap,
  buildMonthMatrix,
  buildWeekMatrix,
  cacheRateCells,
  cacheTrendStats,
  creditAccountShortLabel,
  creditDayWindow,
  creditView,
  dailyTrendView,
  defaultCustomDates,
  donutView,
  formatCreditNumber,
  formatPercentRate,
  formatSpeedRate,
  formatUsagePercent,
  hourText,
  mergeOptions,
  monthsFromHeatmap,
  overviewView,
  rankView,
  sanitizeMergeRules,
  shortDate,
  sourceDetailOf,
  sourceRows,
  updateCustomDates,
  weekOfYear,
  weeksFromHeatmap,
  DONUT_THRESHOLDS,
  REPORT_RANGES,
  type CustomDates,
  type HeatCell,
  type HeatGranularity,
  type HeatMetric,
  type MergeKind,
  type MergeRules,
  type ReportCreditReport,
  type ReportGroup,
  type ReportOrigin,
  type ReportRange,
  type ReportSummary,
  type SourceKind,
  type TrendDimension,
  type TrendMetric,
} from '../core/report-logic'
import {
  BottomSheet,
  CommonScaffold,
  CommonSwitch,
  DashboardCard,
  SegmentedControl,
  TonalChip,
  TonalIconButton,
} from '../ui/components'
import {
  BarChartSvg,
  DonutSvg,
  LineChartSvg,
  ShareMeter,
  heatColor as heatCellColor,
  sliceColor,
} from '../ui/report-charts'

const RANGE_LABELS: Record<ReportRange, string> = {
  today: '今天',
  yesterday: '昨天',
  '7': '7 天',
  '30': '30 天',
  month: '本月',
  all: '全部',
  custom: '自定义',
}

const TREND_DIMENSIONS: ReadonlyArray<{ id: TrendDimension; label: string }> = [
  { id: 'models', label: '模型' },
  { id: 'clients', label: '客户端' },
  { id: 'apiKeys', label: 'API Key' },
]

const TREND_METRICS: ReadonlyArray<{ id: TrendMetric; label: string }> = [
  { id: 'tokens', label: 'Token 用量' },
  { id: 'requests', label: '请求数' },
]

const CACHE_WINDOW_LABELS: Record<string, string> = {
  last10m: '近 10 分钟',
  last1h: '近 1 小时',
  last24h: '近 24 小时',
  last7d: '近 7 天',
}

const MERGE_STORAGE: Record<MergeKind, string> = {
  model: 'agent2api.mobile.report-model-merge-rules',
  provider: 'agent2api.mobile.report-provider-merge-rules',
}

function readMergeRules(kind: MergeKind): MergeRules {
  try {
    const raw = localStorage.getItem(MERGE_STORAGE[kind])
    return raw ? sanitizeMergeRules(JSON.parse(raw)) : {}
  } catch {
    return {}
  }
}

function writeMergeRules(kind: MergeKind, rules: MergeRules): MergeRules {
  const clean = sanitizeMergeRules(rules)
  try {
    if (Object.keys(clean).length) localStorage.setItem(MERGE_STORAGE[kind], JSON.stringify(clean))
    else localStorage.removeItem(MERGE_STORAGE[kind])
  } catch {
    /* 存储不可用时仅本次会话生效 */
  }
  return clean
}

function errorText(error: unknown): string {
  if (error instanceof Error && error.message) return error.message
  if (typeof error === 'string' && error) return error
  return t('未知错误')
}

function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError'
}

function StateBlock({ text, tone = 'muted' }: { text: string; tone?: 'muted' | 'danger' }) {
  return (
    <div
      className='fc-inner-block'
      style={{
        textAlign: 'center',
        padding: '18px 12px',
        fontSize: 12.5,
        color: tone === 'danger' ? 'var(--fc-danger, #ef4444)' : 'var(--fc-text-secondary)',
        lineHeight: 1.5,
      }}
    >
      {text}
    </div>
  )
}

function MetricCell({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className='fc-inner-block' style={{ padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 3 }}>
      <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--fc-text-tertiary)' }}>{label}</span>
      <span className='fc-mono' style={{ fontSize: 16, fontWeight: 700, color: 'var(--fc-text)' }}>{value}</span>
      {sub ? <span style={{ fontSize: 11, color: 'var(--fc-text-secondary)', lineHeight: 1.35 }}>{sub}</span> : null}
    </div>
  )
}

/* ─── 概览 ─────────────────────────────────────────────── */

function OverviewSection({ summary, loading, error }: { summary: ReportSummary | null; loading: boolean; error: string | null }) {
  const pricing = usePricingDisplay()
  const view = useMemo(() => overviewView(summary), [summary])
  const costText = formatCost(view.costUsd, pricing.currency, pricing.exchangeRate)
  return (
    <DashboardCard icon='activity' title={t('统计概览')} subtitle={t('查看用量、调用来源与缓存表现')}>
      {error ? (
        <StateBlock tone='danger' text={t('读取报表失败：{error}', { error })} />
      ) : !summary ? (
        <StateBlock text={loading ? t('正在加载…') : t('暂无趋势数据')} />
      ) : (
        <>
          <div className='fc-report-grid-2'>
            <MetricCell label={t('总 Token')} value={formatCompact(view.tokens)} sub={t('输入 + 输出')} />
            <MetricCell
              label={t('预估费用')}
              value={costText}
              sub={view.unpricedRequests > 0
                ? t('另有 {n} 次未匹配到定价', { n: formatNumber(view.unpricedRequests) })
                : t('按模型官方/自定义单价估算')}
            />
            <MetricCell
              label={t('总请求数')}
              value={formatCompact(view.requests)}
              sub={`${summary.startDate || '—'} — ${summary.endDate || '—'}`}
            />
            <MetricCell
              label={t('成功请求数')}
              value={formatCompact(view.successful)}
              sub={view.successRate === null
                ? t('无请求')
                : t('成功率 {rate} · 失败 {n} 次', {
                  rate: formatPercentRate(view.successRate),
                  n: formatNumber(Math.max(0, view.requests - view.successful)),
                })}
            />
            <MetricCell
              label={t('缓存读取')}
              value={view.cacheRead === null ? '—' : formatCompact(view.cacheRead)}
              sub={view.cacheRead === null
                ? t('历史明细不完整')
                : t('占输入 Token 的 {rate}', { rate: view.cacheRate === null ? '—' : formatPercentRate(view.cacheRate) })}
            />
            <MetricCell
              label={t('活跃天数')}
              value={`${formatNumber(view.activeDays)} / ${formatNumber(view.totalDays)}`}
              sub={t('区间共 {n} 天', { n: view.totalDays })}
            />
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, fontSize: 12, color: 'var(--fc-text-secondary)' }}>
            <span>{t('当前连续天数')} <strong style={{ color: 'var(--fc-text)' }}>{formatNumber(view.streak)}</strong></span>
            <span>
              {t('Top 模型')}{' '}
              <strong style={{ color: 'var(--fc-text)' }}>{view.topModel?.model || '—'}</strong>
              {view.topModel
                ? <small> · {formatCompact(view.topModel.tokens)} · {formatPercentRate(view.topModel.percentage)}</small>
                : null}
            </span>
          </div>
        </>
      )}
    </DashboardCard>
  )
}

/* ─── 用量趋势 ─────────────────────────────────────────── */

function TrendSection({ summary, loading, error }: { summary: ReportSummary | null; loading: boolean; error: string | null }) {
  const pricing = usePricingDisplay()
  const [dimension, setDimension] = useState<TrendDimension>('models')
  const [metric, setMetric] = useState<TrendMetric>('tokens')
  const [type, setType] = useState<'bar' | 'line'>('bar')
  const [selected, setSelected] = useState('__all__')
  const [selectedDate, setSelectedDate] = useState<string | null>(null)

  const view = useMemo(
    () => dailyTrendView(summary, dimension, metric, selected, {
      model: t('未知模型'),
      client: t('未记录客户端'),
      apiKey: t('历史未记录 Key'),
    }),
    [summary, dimension, metric, selected],
  )

  useEffect(() => {
    if (selected !== '__all__' && !view.options.some(option => option.id === selected)) setSelected('__all__')
  }, [view.options, selected])

  const formatValue = (value: number) => (metric === 'tokens' ? formatCompact(value) : formatNumber(value))
  const data = view.rows.map(row => ({ key: row.date, label: row.date, value: row.value }))
  const selectedRow = selectedDate ? view.rows.find(row => row.date === selectedDate) : null
  const shownOptions = view.options.slice(0, 12)

  return (
    <DashboardCard
      icon='spark'
      title={t('用量趋势')}
      subtitle={t('按日统计')}
      trailing={<span style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>{t('按日统计')}</span>}
    >
      {error ? (
        <StateBlock tone='danger' text={t('读取报表失败：{error}', { error })} />
      ) : !summary ? (
        <StateBlock text={loading ? t('正在加载…') : t('暂无趋势数据')} />
      ) : (
        <>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <div style={{ flex: '1 1 130px', minWidth: 0 }}>
              <SegmentedControl inCard options={TREND_METRICS.map(o => ({ id: o.id, label: t(o.label) }))} value={metric} onChange={setMetric} />
            </div>
            <div style={{ flex: '0 0 104px' }}>
              <SegmentedControl
                inCard
                options={[{ id: 'bar', label: t('柱状') }, { id: 'line', label: t('折线') }]}
                value={type}
                onChange={setType}
              />
            </div>
          </div>
          <div style={{ marginTop: 8 }}>
            <SegmentedControl
              inCard
              options={TREND_DIMENSIONS.map(o => ({ id: o.id, label: t(o.label) }))}
              value={dimension}
              onChange={next => { setDimension(next); setSelected('__all__'); setSelectedDate(null) }}
            />
          </div>
          {view.options.length > 0 ? (
            <div className='fc-report-chips' style={{ marginTop: 8 }}>
              <button
                type='button'
                className={`fc-report-chip ${selected === '__all__' ? 'is-active' : ''}`}
                onClick={() => { setSelected('__all__'); setSelectedDate(null) }}
              >
                {t('全部')}
              </button>
              {shownOptions.map(option => (
                <button
                  key={option.id}
                  type='button'
                  className={`fc-report-chip ${selected === option.id ? 'is-active' : ''}`}
                  onClick={() => { setSelected(option.id); setSelectedDate(null) }}
                >
                  {option.label}
                </button>
              ))}
            </div>
          ) : null}
          <div className='fc-inner-block' style={{ marginTop: 8, padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 4 }}>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
              <strong className='fc-mono' style={{ fontSize: 18 }}>{formatValue(view.total)}</strong>
              <span style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)' }}>
                {metric === 'tokens' ? t('Token') : t('请求数')}
              </span>
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)', lineHeight: 1.5 }}>
              {t('日均 {value}', { value: metric === 'tokens' ? `${formatCompact(view.average)} Token` : formatNumber(view.average) })}
              {' · '}{t('预估费用 {cost}', { cost: formatCost(view.totalCostUsd, pricing.currency, pricing.exchangeRate) })}
              {' · '}{t('成功率 {rate}', { rate: view.successRate === null ? '—' : formatPercentRate(view.successRate) })}
            </div>
            {data.length > 0 && view.hasData ? (
              type === 'bar' ? (
                <BarChartSvg
                  data={data}
                  selected={selectedDate}
                  onSelect={key => setSelectedDate(prev => (prev === key ? null : key))}
                  formatValue={formatValue}
                  formatTick={shortDate}
                />
              ) : (
                <LineChartSvg
                  labels={data.map(item => item.label)}
                  series={[{ key: metric, color: 'var(--fc-primary)', values: data.map(item => item.value) }]}
                  selectedIndex={selectedDate ? data.findIndex(item => item.key === selectedDate) : null}
                  onSelectIndex={index => setSelectedDate(data[index]?.key ?? null)}
                />
              )
            ) : (
              <StateBlock text={t('暂无趋势数据')} />
            )}
            {selectedRow ? (
              <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                <span>{selectedRow.date}</span>
                <span className='fc-mono'>
                  {t('{tokens} Token · {requests} 次 · {cost}', {
                    tokens: formatNumber(selectedRow.tokens),
                    requests: formatNumber(selectedRow.requests),
                    cost: formatCost(selectedRow.costUsd, pricing.currency, pricing.exchangeRate),
                  })}
                </span>
              </div>
            ) : data.length > 0 && view.hasData ? (
              <div style={{ fontSize: 11, color: 'var(--fc-text-tertiary)' }}>
                {type === 'bar' ? t('点选柱子查看当天读数') : t('点选图表查看当天读数')}
              </div>
            ) : null}
          </div>
        </>
      )}
    </DashboardCard>
  )
}

/* ─── 用量分布 ─────────────────────────────────────────── */

/**
 * 「模型合并管理 / 提供商合并管理」抽屉。
 *
 * ── 为什么它不再挂在 `DistSection` 的 `DashboardCard` 里面 ─────────────
 * 旧实现把 `MergeSheet` 写在 `DistSection` 的 JSX 里（`DashboardCard` 的
 * `children` 内），`BottomSheet` 走 `createPortal(..., document.body)`。
 * 在 iOS WKWebView 上它看起来正常；但在 Android WebView 上出现过「只能点
 * `<select>`，点关闭 / 遮罩 / 返回键都没反应」—— 外层重建把 Portal 里的
 * 节点挪来挪去、以及遮罩 `onClick` 没判 `target === currentTarget` 时
 * 气泡被内部重渲染吞掉。现在：① 抽屉由 `ReportSheet` 顶层持有并渲染（不再
 * 随 `DistSection` 的 loading/summary 分支抖动重挂）；② 用一个全局 `open`
 * 状态驱动；③ `BottomSheet` 同时注册返回键 + 遮罩 target 判定。
 */
function MergeSheet({
  open,
  kind,
  rawList,
  rules,
  onChange,
  onClose,
}: {
  open: boolean
  kind: MergeKind
  rawList: ReportGroup[] | undefined
  rules: MergeRules
  onChange: (next: MergeRules) => void
  onClose: () => void
}) {
  const unknown = kind === 'model' ? t('未知模型') : t('未知')
  const options = useMemo(() => mergeOptions(rawList, kind, unknown), [rawList, kind, unknown])
  const labels = useMemo(() => new Map(options.map(item => [item.key, item.label])), [options])
  if (!open) return null
  return (
    <BottomSheet open title={kind === 'model' ? t('模型合并管理') : t('提供商合并管理')} onClose={onClose}>
      <p style={{ margin: 0, fontSize: 12, color: 'var(--fc-text-secondary)', lineHeight: 1.5 }}>
        {kind === 'model'
          ? t('选择合并目标模型后，报表中的模型用量、Top 模型与趋势图将同步合并统计。保持原名即不合并。')
          : t('选择合并目标提供商后，报表中的提供商用量与 Top 提供商将同步合并统计。保持原名即不合并。')}
      </p>
      {options.length === 0 ? (
        <StateBlock text={kind === 'model' ? t('当前范围内暂无可合并的模型') : t('当前范围内暂无可合并的提供商')} />
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {options.map(item => {
            const targetKey = rules[item.key] || ''
            return (
              <div key={item.key} className='fc-inner-block' style={{ padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                  <span style={{ fontSize: 13, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {item.label}
                  </span>
                  <span className='fc-mono' style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>
                    {formatCompact(item.tokens)}
                  </span>
                </div>
                <select
                  className='fc-report-select'
                  value={targetKey}
                  aria-label={t('选择 {name} 的合并目标', { name: item.label })}
                  onChange={event => {
                    const next = { ...rules }
                    const value = event.target.value
                    if (value) next[item.key] = value
                    else delete next[item.key]
                    onChange(writeMergeRules(kind, next))
                  }}
                >
                  <option value=''>{t('保持原名')}</option>
                  {options.filter(option => option.key !== item.key).map(option => (
                    <option key={option.key} value={option.key}>{option.label}</option>
                  ))}
                </select>
                {targetKey ? (
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11.5, color: 'var(--fc-text-secondary)' }}>
                    <span>{t('合并为…')} {labels.get(targetKey) || targetKey}</span>
                    <button
                      type='button'
                      className='fc-btn is-sm is-pill'
                      onClick={() => {
                        const next = { ...rules }
                        delete next[item.key]
                        onChange(writeMergeRules(kind, next))
                      }}
                    >
                      {t('恢复原名')}
                    </button>
                  </div>
                ) : null}
              </div>
            )
          })}
        </div>
      )}
    </BottomSheet>
  )
}

function DistSection({
  summary,
  loading,
  error,
  modelRules,
  providerRules,
  onModelRulesChange,
  onProviderRulesChange,
  onManageMerge,
}: {
  summary: ReportSummary | null
  loading: boolean
  error: string | null
  modelRules: MergeRules
  providerRules: MergeRules
  onModelRulesChange: (next: MergeRules) => void
  onProviderRulesChange: (next: MergeRules) => void
  onManageMerge: (kind: MergeKind) => void
}) {
  const [kind, setKind] = useState<MergeKind>('model')
  const [mergeEnabled, setMergeEnabled] = useState(true)
  const [threshold, setThreshold] = useState(1)
  const [expandedOther, setExpandedOther] = useState(false)

  const rawModels = summary?.models
  const rawProviders = summary?.providers
  const rules = kind === 'model' ? modelRules : providerRules
  const mergedModels = useMemo(
    () => applyMergeRules(rawModels, modelRules, 'model', t('未知模型')),
    [rawModels, modelRules],
  )
  const mergedProviders = useMemo(
    () => applyMergeRules(rawProviders, providerRules, 'provider', t('未知')),
    [rawProviders, providerRules],
  )
  const list = kind === 'model' ? mergedModels : mergedProviders
  const view = useMemo(
    () => donutView(
      list,
      mergeEnabled ? threshold : 0,
      kind === 'model' ? t('未知模型') : t('未知'),
      count => t('其他（{n} 项）', { n: formatNumber(count) }),
    ),
    [list, kind, mergeEnabled, threshold],
  )
  const ruleCount = Object.keys(rules).length

  return (
    <DashboardCard
      icon='cube'
      title={t('用量分布')}
      subtitle={t('按 Token 统计')}
      trailing={
        <button
          type='button'
          className='fc-btn is-tonal is-sm is-pill'
          onClick={() => onManageMerge(kind)}
        >
          {ruleCount > 0 ? t('合并管理（{n}）', { n: formatNumber(ruleCount) }) : t('合并管理')}
        </button>
      }
    >
      {error ? (
        <StateBlock tone='danger' text={t('读取报表失败：{error}', { error })} />
      ) : !summary ? (
        <StateBlock text={loading ? t('正在加载…') : t('所选范围内还没有模型用量')} />
      ) : (
        <>
          <SegmentedControl
            inCard
            options={[{ id: 'model', label: t('模型') }, { id: 'provider', label: t('提供商') }]}
            value={kind}
            onChange={next => { setKind(next); setExpandedOther(false) }}
          />
          {!view ? (
            <StateBlock text={kind === 'model' ? t('所选范围内还没有模型用量') : t('所选范围内还没有提供商用量')} />
          ) : (
            <>
              <div style={{ display: 'flex', alignItems: 'center', gap: 14, marginTop: 10 }}>
                <DonutSvg
                  slices={view.data.map(item => ({
                    key: item.key,
                    percentage: item.percentage,
                    color: item.other ? '#94a3b8' : sliceColor(item.colorIndex),
                  }))}
                  centerTitle={formatCompact(view.total)}
                  centerSub={t('Token')}
                />
                <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {view.data.slice(0, 6).map(item => (
                    <div key={item.key} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                      <span style={{ width: 8, height: 8, borderRadius: 2, background: item.other ? '#94a3b8' : sliceColor(item.colorIndex), flexShrink: 0 }} />
                      <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {item.name}
                      </span>
                      <span className='fc-mono' style={{ color: 'var(--fc-text-secondary)' }}>{formatUsagePercent(item.percentage)}</span>
                    </div>
                  ))}
                  {view.data.length > 6 ? (
                    <span style={{ fontSize: 11, color: 'var(--fc-text-tertiary)' }}>
                      {t('…还有 {n} 项', { n: formatNumber(view.data.length - 6) })}
                    </span>
                  ) : null}
                </div>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 10 }}>
                {view.rows.map(item => (
                  <div key={item.key} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5 }}>
                      <span style={{ width: 8, height: 8, borderRadius: 2, background: sliceColor(item.colorIndex), flexShrink: 0 }} />
                      <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{item.name}</span>
                      <span className='fc-mono' style={{ fontWeight: 600 }}>{formatCompact(item.tokens)}</span>
                      <span className='fc-mono' style={{ width: 52, textAlign: 'right', color: 'var(--fc-text-secondary)' }}>
                        {formatUsagePercent(item.percentage)}
                      </span>
                    </div>
                    <ShareMeter value={item.percentage * 100} />
                    <span style={{ fontSize: 11, color: 'var(--fc-text-tertiary)' }}>
                      {t('{n} 次请求', { n: formatNumber(item.requests) })}
                    </span>
                  </div>
                ))}
              </div>
              {view.mergedCount > 0 ? (
                <div style={{ marginTop: 8 }}>
                  <button type='button' className='fc-btn is-tonal is-sm is-pill' onClick={() => setExpandedOther(v => !v)}>
                    {expandedOther ? t('收起其他明细') : t('展开其他明细')}
                  </button>
                  {expandedOther ? (
                    <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 4 }}>
                      {view.rows.filter(row => row.percentage < threshold / 100).map(row => (
                        <div key={row.key} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5, color: 'var(--fc-text-secondary)' }}>
                          <span>{row.name}</span>
                          <span className='fc-mono'>{formatCompact(row.tokens)} · {formatUsagePercent(row.percentage)}</span>
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
              ) : null}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 12.5 }}>
                  <CommonSwitch checked={mergeEnabled} onChange={setMergeEnabled} />
                  <span>{t('合并小项')}</span>
                </label>
                <select
                  className='fc-report-select'
                  style={{ width: 112 }}
                  disabled={!mergeEnabled}
                  value={String(threshold)}
                  aria-label={t('小项合并阈值')}
                  onChange={event => {
                    const value = Number(event.target.value)
                    if (DONUT_THRESHOLDS.some(option => option === value)) setThreshold(value)
                  }}
                >
                  {DONUT_THRESHOLDS.map(value => <option key={value} value={String(value)}>{`${value}%`}</option>)}
                </select>
              </div>
              <p style={{ margin: 0, fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.5 }}>
                {t('合并只作用于饼图。低于阈值的扇区归入“其他”，右侧列表完整保留每个项目，总量和占比不变。')}
              </p>
            </>
          )}
        </>
      )}
    </DashboardCard>
  )
}

/* ─── 热力图 ───────────────────────────────────────────── */

function heatValueText(metric: HeatMetric, cell: HeatCell, currency: 'usd' | 'cny', rate: number): string {
  if (metric === 'cost') return formatCost(cell.costUsd, currency, rate)
  if (metric === 'requests') return t('{n} 次请求', { n: formatNumber(cell.requests) })
  return `${formatCompact(cell.tokens)} Token`
}

function HeatmapSection({ summary, loading, error }: { summary: ReportSummary | null; loading: boolean; error: string | null }) {
  const pricing = usePricingDisplay()
  const [granularity, setGranularity] = useState<HeatGranularity>('auto')
  const [metric, setMetric] = useState<HeatMetric>('tokens')
  const [selectedCell, setSelectedCell] = useState<HeatCell | null>(null)
  const now = useMemo(() => new Date(), [])

  const dayGrid = useMemo(() => {
    if (!summary || (granularity !== 'auto' && granularity !== 'day')) return null
    const useTrend = granularity === 'auto'
      && summary.range !== 'all'
      && Array.isArray(summary.dailyTrend)
      && summary.dailyTrend.length > 0
      && summary.dailyTrend.length < 365
    const days = useTrend ? summary.dailyTrend : summary.heatmap
    return buildDayHeatmap(days, metric)
  }, [summary, granularity, metric])

  const weekRows = useMemo(() => {
    if (!summary || granularity !== 'week') return []
    const weeks = Array.isArray(summary.heatmapWeeks) && summary.heatmapWeeks.length
      ? summary.heatmapWeeks
      : weeksFromHeatmap(summary.heatmap)
    return buildWeekMatrix(weeks, metric, now.getFullYear(), weekOfYear(now))
  }, [summary, granularity, metric, now])

  const monthRows = useMemo(() => {
    if (!summary || granularity !== 'month') return []
    const months = Array.isArray(summary.heatmapMonths) && summary.heatmapMonths.length
      ? summary.heatmapMonths
      : monthsFromHeatmap(summary.heatmap)
    return buildMonthMatrix(months, metric, now.getFullYear(), now.getMonth() + 1)
  }, [summary, granularity, metric, now])

  const streak = overviewView(summary).streak
  const subtitle = granularity === 'week'
    ? t('按周聚合')
    : granularity === 'month'
      ? t('按月聚合')
      : granularity === 'auto'
        ? t('跟随筛选')
        : t('近 1 年 · 按天（每列 1 周）')

  return (
    <DashboardCard icon='calendar' title={t('用量热力图')} subtitle={subtitle}>
      {error ? (
        <StateBlock tone='danger' text={t('读取报表失败：{error}', { error })} />
      ) : !summary ? (
        <StateBlock text={loading ? t('正在加载…') : t('暂无热力图数据')} />
      ) : (
        <>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>
              {t('连续活跃')} <strong style={{ color: 'var(--fc-text)' }}>{formatNumber(streak)}</strong> {t('天')}
            </span>
            <div style={{ flex: '1 1 150px' }}>
              <SegmentedControl
                inCard
                options={[
                  { id: 'auto', label: t('跟随筛选') },
                  { id: 'week', label: t('按周') },
                  { id: 'month', label: t('按月') },
                ]}
                value={granularity === 'day' ? 'auto' : granularity}
                onChange={next => { setGranularity(next); setSelectedCell(null) }}
              />
            </div>
          </div>
          <SegmentedControl
            inCard
            options={[
              { id: 'tokens', label: t('Token') },
              { id: 'requests', label: t('请求') },
              { id: 'cost', label: t('费用') },
            ]}
            value={metric}
            onChange={next => { setMetric(next); setSelectedCell(null) }}
          />
          <div style={{ marginTop: 10 }}>
            {granularity === 'week' ? (
              weekRows.length === 0 ? <StateBlock text={t('暂无热力图数据')} /> : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {weekRows.map(row => (
                    <div key={row.year} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span style={{ width: 34, fontSize: 11, color: 'var(--fc-text-tertiary)' }}>{row.year}</span>
                      <div style={{ flex: 1, display: 'grid', gridTemplateColumns: 'repeat(52, minmax(0, 1fr))', gap: 2 }}>
                        {row.cells.map(cell => (
                          <button
                            key={cell.key}
                            type='button'
                            aria-label={cell.date}
                            disabled={cell.future}
                            onClick={() => setSelectedCell(cell)}
                            style={{
                              height: 14,
                              padding: 0,
                              border: selectedCell?.key === cell.key ? '1.5px solid var(--fc-text)' : 'none',
                              borderRadius: 2,
                              background: cell.future ? 'transparent' : heatCellColor(cell.level),
                              opacity: cell.future ? 0.35 : 1,
                            }}
                          />
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )
            ) : granularity === 'month' ? (
              monthRows.length === 0 ? <StateBlock text={t('暂无热力图数据')} /> : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {monthRows.map(row => (
                    <div key={row.year} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span style={{ width: 34, fontSize: 11, color: 'var(--fc-text-tertiary)' }}>{row.year}</span>
                      <div style={{ flex: 1, display: 'grid', gridTemplateColumns: 'repeat(12, minmax(0, 1fr))', gap: 2 }}>
                        {row.cells.map(cell => (
                          <button
                            key={cell.key}
                            type='button'
                            aria-label={cell.date}
                            disabled={cell.future}
                            onClick={() => setSelectedCell(cell)}
                            style={{
                              height: 24,
                              padding: 0,
                              border: selectedCell?.key === cell.key ? '1.5px solid var(--fc-text)' : 'none',
                              borderRadius: 3,
                              background: cell.future ? 'transparent' : heatCellColor(cell.level),
                              color: cell.level >= 3 ? '#fff' : 'var(--fc-text-secondary)',
                              fontSize: 8,
                              overflow: 'hidden',
                            }}
                          >
                            {cell.future || cell.value <= 0 ? '' : metric === 'cost' ? formatCost(cell.costUsd, pricing.currency, pricing.exchangeRate) : formatCompact(cell.value)}
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )
            ) : dayGrid ? (
              <div style={{ overflowX: 'auto', paddingBottom: 4 }}>
                <div
                  style={{
                    display: 'grid',
                    gridTemplateRows: 'repeat(7, 9px)',
                    gridAutoFlow: 'column',
                    gridAutoColumns: '9px',
                    gap: 2,
                    minWidth: Math.min(320, dayGrid.cols * 11),
                  }}
                >
                  {dayGrid.cells.map((cell, index) => cell ? (
                    <button
                      key={cell.key || `pad-${index}`}
                      type='button'
                      onClick={() => setSelectedCell(cell)}
                      aria-label={cell.date}
                      style={{
                        width: 9,
                        height: 9,
                        padding: 0,
                        border: selectedCell?.key === cell.key ? '1.5px solid var(--fc-text)' : 'none',
                        borderRadius: 2,
                        background: heatCellColor(cell.level),
                      }}
                    />
                  ) : <span key={`pad-${index}`} style={{ width: 9, height: 9 }} />)}
                </div>
              </div>
            ) : (
              <StateBlock text={t('暂无热力图数据')} />
            )}
          </div>
          {selectedCell ? (
            <div className='fc-inner-block' style={{ marginTop: 8, padding: '8px 10px', fontSize: 12, display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
              <span>{selectedCell.date}</span>
              <span className='fc-mono' style={{ color: 'var(--fc-text-secondary)' }}>
                {heatValueText(metric, selectedCell, pricing.currency, pricing.exchangeRate)}
                {' · '}{t('请求')} {formatNumber(selectedCell.requests)}
                {' · '}{formatCost(selectedCell.costUsd, pricing.currency, pricing.exchangeRate)}
              </span>
            </div>
          ) : (
            <div style={{ marginTop: 6, fontSize: 11, color: 'var(--fc-text-tertiary)' }}>
              {t('点选格子查看读数')}
            </div>
          )}
          <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginTop: 6, fontSize: 10.5, color: 'var(--fc-text-tertiary)' }}>
            <span>{t('少')}</span>
            {[0, 1, 2, 3, 4].map(level => (
              <span key={level} style={{ width: 9, height: 9, borderRadius: 2, background: heatCellColor(level) }} />
            ))}
            <span>{t('多')}</span>
          </div>
        </>
      )}
    </DashboardCard>
  )
}

/* ─── 缓存命中率与近 24h 趋势 ────────────────────────── */

function CacheSection({ summary, loading, error }: { summary: ReportSummary | null; loading: boolean; error: string | null }) {
  const [visible, setVisible] = useState({ rate: true, tokens: true, speed: true })
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null)
  const cells = useMemo(() => cacheRateCells(summary?.cacheRates), [summary])
  const stats = useMemo(() => cacheTrendStats(summary?.cacheTrend24h), [summary])
  const toggle = (key: 'rate' | 'tokens' | 'speed') => {
    setVisible(current => {
      const next = { ...current, [key]: !current[key] }
      if (!next.rate && !next.tokens && !next.speed) return current
      return next
    })
  }
  const labels = stats.points.map(point => hourText(point.hour))
  const series = [
    ...(visible.rate ? [{ key: 'rate', color: '#3b82f6', values: stats.points.map(point => point.rate) }] : []),
    ...(visible.tokens ? [{ key: 'tokens', color: '#10b981', values: stats.points.map(point => point.tokens) }] : []),
    ...(visible.speed ? [{ key: 'speed', color: '#f59e0b', values: stats.points.map(point => point.speed) }] : []),
  ]
  const selectedPoint = selectedIndex !== null ? stats.points[selectedIndex] : null
  return (
    <DashboardCard icon='bolt' title={t('缓存命中率')} subtitle={t('按本地整点统计')}>
      {error ? (
        <StateBlock tone='danger' text={t('读取报表失败：{error}', { error })} />
      ) : !summary ? (
        <StateBlock text={loading ? t('正在加载…') : t('暂无缓存趋势数据')} />
      ) : (
        <>
          <div className='fc-report-grid-2'>
            {cells.map(cell => (
              <MetricCell
                key={cell.key}
                label={t(CACHE_WINDOW_LABELS[cell.key])}
                value={cell.rate === null ? '—' : formatPercentRate(cell.rate)}
                sub={t('命中 {hit} / 输入 {input}', {
                  hit: formatCompact(cell.hitTokens),
                  input: formatCompact(cell.inputTokens),
                })}
              />
            ))}
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px 14px', marginTop: 8, fontSize: 11.5, color: 'var(--fc-text-secondary)' }}>
            <span>{t('最近整点命中率')} <strong style={{ color: 'var(--fc-text)' }}>{stats.latestRate === null ? '—' : formatPercentRate(stats.latestRate)}</strong></span>
            <span>{t('24 小时整体命中率')} <strong style={{ color: 'var(--fc-text)' }}>{stats.overallRate === null ? '—' : formatPercentRate(stats.overallRate)}</strong></span>
            <span>{t('24 小时总用量')} <strong style={{ color: 'var(--fc-text)' }}>{formatCompact(stats.totalTokens)} Token</strong></span>
            <span>{t('24 小时请求数')} <strong style={{ color: 'var(--fc-text)' }}>{stats.requests === null ? '—' : formatNumber(stats.requests)}</strong></span>
            <span>{t('24 小时平均速度')} <strong style={{ color: 'var(--fc-text)' }}>{formatSpeedRate(stats.avgSpeed)}</strong></span>
          </div>
          <div className='fc-inner-block' style={{ marginTop: 8, padding: '10px 8px 6px' }}>
            {!stats.hasHours ? (
              <StateBlock text={t('暂无缓存趋势数据')} />
            ) : (
              <>
                <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>{t('近 24 小时缓存命中率趋势')}</div>
                <LineChartSvg
                  labels={labels}
                  series={series}
                  selectedIndex={selectedIndex}
                  onSelectIndex={index => setSelectedIndex(prev => (prev === index ? null : index))}
                />
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 4 }}>
                  <button type='button' className={`fc-report-chip ${visible.rate ? 'is-active' : ''}`} onClick={() => toggle('rate')}>
                    <i style={{ width: 7, height: 7, borderRadius: 999, background: '#3b82f6', display: 'inline-block', marginRight: 5 }} />
                    {t('缓存命中率')}
                  </button>
                  <button type='button' className={`fc-report-chip ${visible.tokens ? 'is-active' : ''}`} onClick={() => toggle('tokens')}>
                    <i style={{ width: 7, height: 7, borderRadius: 999, background: '#10b981', display: 'inline-block', marginRight: 5 }} />
                    {t('总 Token')}
                  </button>
                  <button type='button' className={`fc-report-chip ${visible.speed ? 'is-active' : ''}`} onClick={() => toggle('speed')}>
                    <i style={{ width: 7, height: 7, borderRadius: 999, background: '#f59e0b', display: 'inline-block', marginRight: 5 }} />
                    {t('输出速度')}
                  </button>
                </div>
                {selectedPoint ? (
                  <div style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)', marginTop: 6, display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                    <span>{labels[selectedIndex as number]}</span>
                    <span className='fc-mono'>
                      {selectedPoint.rate === null ? '—' : formatPercentRate(selectedPoint.rate)}
                      {' · '}{selectedPoint.tokens === null ? '—' : formatCompact(selectedPoint.tokens)} Token
                      {' · '}{formatSpeedRate(selectedPoint.speed)}
                    </span>
                  </div>
                ) : (
                  <div style={{ fontSize: 11, color: 'var(--fc-text-tertiary)', marginTop: 4 }}>{t('点选图表查看完整读数')}</div>
                )}
              </>
            )}
          </div>
        </>
      )}
    </DashboardCard>
  )
}

/* ─── 积分消耗 ─────────────────────────────────────────── */

function CreditsSection({
  report,
  loading,
  error,
}: {
  report: ReportCreditReport | null
  loading: boolean
  error: string | null
}) {
  const [count, setCount] = useState(10)
  const [view, setView] = useState<'daily' | 'rank'>('daily')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [pageOffset, setPageOffset] = useState(0)
  const [selectedDate, setSelectedDate] = useState<string | null>(null)

  const hasDaily = Boolean(report?.accounts.some(row => Array.isArray(row.daily)))
  const daily = view === 'daily' && hasDaily
  const credit = useMemo(() => creditView(report, count, selectedId, daily), [report, count, selectedId, daily])
  const selected = daily ? credit.shown.find(row => row.id === selectedId) : undefined
  const dayWindow = useMemo(() => {
    if (!report) return { rows: [], page: 0, pages: 0 }
    return creditDayWindow(report.startDate, report.endDate, pageOffset, credit.points)
  }, [report, pageOffset, credit.points])
  const selectedPoint = selectedDate ? dayWindow.rows.find(row => row.date === selectedDate) : null

  useEffect(() => {
    setPageOffset(0)
    setSelectedDate(null)
  }, [report?.startDate, report?.endDate, selectedId, daily])

  const countLabel = count === 0 ? t('全部') : t('前 {n} 名', { n: count })
  const titleTip = t('按账号统计的实测积分消耗，来自定时记录的余额快照。上游按批结算，读数是采样下限而非精确值：跨零点的变化可能未计入任何一天，已用额度回落（套餐到期或重置）时的消耗也算不出来，标「偏低」的账号有这类情况。它记的是账号在上游的总消耗，不只是本网关用掉的部分。')

  return (
    <DashboardCard
      icon='dollar'
      title={t('积分消耗')}
      subtitle={report ? `${report.startDate} — ${report.endDate}` : undefined}
      trailing={
        hasDaily && report && report.accounts.length > 0 ? (
          <select
            className='fc-report-select'
            style={{ width: 108 }}
            value={String(count)}
            aria-label={t('积分消耗显示数量')}
            onChange={event => setCount(Number(event.target.value))}
          >
            {[5, 10, 20, 0].map(value => (
              <option key={value} value={String(value)}>{value === 0 ? t('全部') : t('前 {n} 名', { n: value })}</option>
            ))}
          </select>
        ) : null
      }
    >
      {error ? (
        <StateBlock tone='danger' text={t('读取积分报表失败：{error}', { error })} />
      ) : loading && !report ? (
        <StateBlock text={t('正在加载…')} />
      ) : !report ? (
        <StateBlock text={t('还没有积分快照：余额查询成功后开始记录')} />
      ) : report.accounts.length === 0 ? (
        <StateBlock
          text={report.firstSnapshotAt != null
            ? t('所选范围内未测得积分消耗（快照不足时无法计算）')
            : t('还没有积分快照：余额查询成功后开始记录')}
        />
      ) : (
        <>
          <p style={{ margin: 0, fontSize: 11, color: 'var(--fc-text-tertiary)', lineHeight: 1.5 }}>{titleTip}</p>
          {hasDaily ? (
            <div style={{ marginTop: 8 }}>
              <SegmentedControl
                inCard
                options={[{ id: 'daily', label: t('按天查看') }, { id: 'rank', label: t('账号排行') }]}
                value={view}
                onChange={next => { setView(next); setSelectedId(null) }}
              />
            </div>
          ) : null}
          <div className='fc-report-grid-2' style={{ marginTop: 8 }}>
            <MetricCell label={t('全部账号实测合计')} value={`${formatCreditNumber(credit.total)} ${t('积分')}`} sub={`${report.startDate} — ${report.endDate}`} />
            {credit.stats.average !== null && credit.stats.peak && report.startDate !== report.endDate ? (
              <>
                <MetricCell
                  label={t('日均')}
                  value={formatCreditNumber(credit.stats.average)}
                  sub={t('{n} 天有读数', { n: credit.stats.measured })}
                />
                <MetricCell
                  label={t('单日最高')}
                  value={formatCreditNumber(credit.stats.peak.value)}
                  sub={shortDate(credit.stats.peak.date)}
                />
              </>
            ) : null}
          </div>
          {report.firstSnapshotAt != null ? (
            <div style={{ fontSize: 11, color: 'var(--fc-text-tertiary)', marginTop: 6 }}>
              {t('自 {date} 起记录', { date: new Date(report.firstSnapshotAt).toLocaleDateString() })}
            </div>
          ) : null}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 10 }}>
            {credit.shown.map((row, index) => {
              const active = selected?.id === row.id
              const ratio = credit.max > 0 ? Math.max(2, Math.min(100, (row.creditUsed / credit.max) * 100)) : 0
              const shareText = credit.total > 0 ? `${((row.creditUsed / credit.total) * 100).toFixed(1)}%` : '—'
              const inner = (
                <>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5 }}>
                    <span className='fc-mono' style={{ color: 'var(--fc-text-tertiary)', width: 20 }}>{String(index + 1).padStart(2, '0')}</span>
                    <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {creditAccountShortLabel(row.label, row.id)}
                    </span>
                    {row.resets > 0 ? <TonalChip tone='warning'>{t('偏低')}</TonalChip> : null}
                    {row.partial ? <TonalChip tone='neutral'>{t('不完整')}</TonalChip> : null}
                    <span className='fc-mono' style={{ fontWeight: 700 }}>{formatCreditNumber(row.creditUsed)}</span>
                    <span className='fc-mono' style={{ color: 'var(--fc-text-secondary)', width: 46, textAlign: 'right' }}>{shareText}</span>
                  </div>
                  <ShareMeter value={ratio} />
                  {row.resets > 0 || row.partial ? (
                    <div style={{ fontSize: 11, color: 'var(--fc-text-tertiary)' }}>
                      {row.resets > 0 ? t('已用额度回落 {n} 次，读数偏低', { n: row.resets }) : ''}
                      {row.resets > 0 && row.partial ? ' · ' : ''}
                      {row.partial ? t('当天有账号只有一条余额记录，读数不完整') : ''}
                    </div>
                  ) : null}
                </>
              )
              return daily ? (
                <button
                  key={row.id}
                  type='button'
                  className={`fc-inner-block ${active ? 'is-selected' : ''}`}
                  style={{
                    padding: '10px 12px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                    textAlign: 'left',
                    border: active ? '1.5px solid var(--fc-primary)' : undefined,
                    cursor: 'pointer',
                    background: 'var(--fc-inset)',
                  }}
                  onClick={() => setSelectedId(prev => (prev === row.id ? null : row.id))}
                >
                  {inner}
                </button>
              ) : (
                <div key={row.id} className='fc-inner-block' style={{ padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {inner}
                </div>
              )
            })}
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 11.5, color: 'var(--fc-text-secondary)', marginTop: 8, flexWrap: 'wrap' }}>
            <span>{t('前 {n} 名占全部消耗 {pct}', { n: credit.shown.length, pct: `${(Math.min(1, credit.shownShare) * 100).toFixed(1)}%` })}</span>
            <span>{t('{n} 个账号有消耗', { n: credit.activeAccounts })}</span>
          </div>
          {daily ? (
            <section style={{ marginTop: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 4 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                  <strong style={{ fontSize: 13 }}>{t('每日消耗')}</strong>
                  <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {selected ? selected.label : t('全部账号')}
                  </span>
                </div>
                {selected ? (
                  <button type='button' className='fc-btn is-tonal is-sm is-pill' onClick={() => setSelectedId(null)}>
                    {t('显示全部')}
                  </button>
                ) : null}
              </div>
              <div className='fc-inner-block' style={{ padding: '10px 8px 6px' }}>
                {dayWindow.rows.length === 0 ? (
                  <StateBlock text={t('所选范围内未测得积分消耗（快照不足时无法计算）')} />
                ) : (
                  <BarChartSvg
                    data={dayWindow.rows.map(row => ({ key: row.date, label: row.date, value: row.value }))}
                    selected={selectedDate}
                    onSelect={key => setSelectedDate(prev => (prev === key ? null : key))}
                    formatValue={value => formatCreditNumber(value)}
                    formatTick={shortDate}
                  />
                )}
                {dayWindow.pages > 1 ? (
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 6 }}>
                    <button type='button' className='fc-btn is-tonal is-sm is-pill' disabled={dayWindow.page + 1 >= dayWindow.pages} onClick={() => setPageOffset(dayWindow.page + 1)}>
                      {t('上一页')}
                    </button>
                    <span style={{ fontSize: 11, color: 'var(--fc-text-secondary)' }}>
                      {dayWindow.rows.length ? `${dayWindow.rows[0].date} — ${dayWindow.rows[dayWindow.rows.length - 1].date}` : ''}
                    </span>
                    <button type='button' className='fc-btn is-tonal is-sm is-pill' disabled={dayWindow.page === 0} onClick={() => setPageOffset(dayWindow.page - 1)}>
                      {t('下一页')}
                    </button>
                  </div>
                ) : null}
                {selectedPoint ? (
                  <div style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)', marginTop: 6, display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                    <span>{selectedPoint.date}</span>
                    <span className='fc-mono'>
                      {selectedPoint.value === null ? t('未测得') : `${formatCreditNumber(selectedPoint.value)} ${t('积分')}`}
                      {selectedPoint.partial ? ` · ${t('不完整')}` : ''}
                      {selectedPoint.resets > 0 ? ` · ${t('偏低')} ${selectedPoint.resets}` : ''}
                    </span>
                  </div>
                ) : null}
              </div>
              <p style={{ margin: '4px 0 0', fontSize: 11, color: 'var(--fc-text-tertiary)' }}>
                {selected ? t('空白表示未测得消耗，不等于没有使用') : t('点选账号可查看该账号每天的消耗')}
              </p>
            </section>
          ) : null}
        </>
      )}
    </DashboardCard>
  )
}

/* ─── 排行（Top 账号 / 模型 / 提供商） ─────────────────── */

function RankSection({ summary, loading, error }: { summary: ReportSummary | null; loading: boolean; error: string | null }) {
  const pricing = usePricingDisplay()
  const [tab, setTab] = useState<'accounts' | 'models' | 'providers'>('accounts')
  const [count, setCount] = useState(5)
  const list = tab === 'accounts' ? summary?.accounts : tab === 'models' ? summary?.models : summary?.providers
  const unknown = tab === 'accounts' ? t('未知账号') : tab === 'models' ? t('未知模型') : t('未知')
  const view = useMemo(() => rankView(list, count, value => formatCompact(value), unknown), [list, count, unknown])
  const emptyText = tab === 'accounts'
    ? t('所选范围内还没有账号用量')
    : tab === 'models'
      ? t('所选范围内还没有模型用量')
      : t('所选范围内还没有提供商用量')

  return (
    <DashboardCard
      icon='history'
      title={t('Top 账号')}
      subtitle={t('按 Token 用量从多到少排')}
      trailing={
        <select
          className='fc-report-select'
          style={{ width: 108 }}
          value={String(count)}
          aria-label={t('{title}显示数量', { title: t('Top 账号') })}
          onChange={event => setCount(Number(event.target.value))}
        >
          {[5, 10, 20, 0].map(value => (
            <option key={value} value={String(value)}>{value === 0 ? t('全部') : t('前 {n} 名', { n: value })}</option>
          ))}
        </select>
      }
    >
      {error ? (
        <StateBlock tone='danger' text={t('读取报表失败：{error}', { error })} />
      ) : !summary ? (
        <StateBlock text={loading ? t('正在加载…') : emptyText} />
      ) : (
        <>
          <SegmentedControl
            inCard
            options={[
              { id: 'accounts', label: t('按账号') },
              { id: 'models', label: t('按模型') },
              { id: 'providers', label: t('按提供商') },
            ]}
            value={tab}
            onChange={setTab}
          />
          {view.shown.length === 0 ? (
            <StateBlock text={emptyText} />
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 8 }}>
              {view.shown.map((row, index) => {
                const providerLabel = tab === 'accounts' && row.provider
                  ? providerDisplayName(row.provider, row.providerLabel)
                  : tab === 'providers'
                    ? providerDisplayName(row.id, row.name)
                    : ''
                return (
                  <div key={row.key} className='fc-inner-block' style={{ padding: '9px 11px', display: 'flex', flexDirection: 'column', gap: 5 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5 }}>
                      <span className='fc-mono' style={{ color: 'var(--fc-text-tertiary)', width: 20 }}>{String(index + 1).padStart(2, '0')}</span>
                      <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: 600 }}>
                        {row.name}
                      </span>
                      {providerLabel && providerLabel !== row.name ? (
                        <TonalChip tone='primary'>{providerLabel}</TonalChip>
                      ) : null}
                      <span className='fc-mono' style={{ fontWeight: 700 }}>
                        {row.tokensText}
                        {row.costUsd > 0 ? (
                          <small style={{ marginLeft: 5, fontWeight: 400, color: 'var(--fc-text-tertiary)' }}>
                            {formatCost(row.costUsd, pricing.currency, pricing.exchangeRate)}
                          </small>
                        ) : null}
                      </span>
                    </div>
                    <ShareMeter value={row.barWidth} />
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: 'var(--fc-text-secondary)' }}>
                      <span>{t('{n} 次请求', { n: formatNumber(row.requests) })}</span>
                      <span>{row.percentText}</span>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 11.5, color: 'var(--fc-text-secondary)', marginTop: 8, flexWrap: 'wrap' }}>
            <span>{t('前 {n} 名占全部用量 {pct}', { n: view.shown.length, pct: `${(Math.min(1, view.shownShare) * 100).toFixed(1)}%` })}</span>
            <span>{formatCompact(view.totalTokens)} tokens</span>
          </div>
        </>
      )}
    </DashboardCard>
  )
}

/* ─── 调用来源透视 ─────────────────────────────────────── */

function SourceSection({
  summary,
  loading,
  error,
  range,
  dates,
  origin,
}: {
  summary: ReportSummary | null
  loading: boolean
  error: string | null
  range: ReportRange
  dates: CustomDates | undefined
  origin: ReportOrigin
}) {
  const pricing = usePricingDisplay()
  const hasClients = Array.isArray(summary?.clients)
  const hasIps = Array.isArray(summary?.clientIps)
  const hasKeys = Array.isArray(summary?.apiKeys)
  const [kind, setKind] = useState<SourceKind>('clients')
  const [sort, setSort] = useState<'tokens' | 'requests'>('tokens')
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const [expanded, setExpanded] = useState(false)
  const [detailSummary, setDetailSummary] = useState<ReportSummary | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState<string | null>(null)

  useEffect(() => {
    if (kind === 'clients' && !hasClients) setKind(hasIps ? 'clientIps' : hasKeys ? 'apiKeys' : 'clients')
    else if (kind === 'clientIps' && !hasIps) setKind(hasClients ? 'clients' : hasKeys ? 'apiKeys' : 'clients')
    else if (kind === 'apiKeys' && !hasKeys) setKind(hasClients ? 'clients' : hasIps ? 'clientIps' : 'apiKeys')
  }, [kind, hasClients, hasIps, hasKeys])

  const list = kind === 'clients' ? summary?.clients : kind === 'clientIps' ? summary?.clientIps : summary?.apiKeys
  const rows = useMemo(() => sourceRows(list, kind, sort, {
    unrecordedClient: t('未记录客户端'),
    other: t('其它'),
    unrecordedIp: t('未记录 IP'),
    noAuth: t('免鉴权调用'),
    envKey: t('环境变量 Key'),
    localDirect: t('本机直连'),
    historicalKey: t('历史未记录 Key'),
    unnamed: t('未命名'),
  }), [list, kind, sort])
  const selected = rows.find(row => row.key === selectedKey) || rows[0] || null

  useEffect(() => {
    if (!summary || !selected || kind === 'clientIps') {
      setDetailSummary(null)
      setDetailError(null)
      setDetailLoading(false)
      return
    }
    const controller = new AbortController()
    let alive = true
    setDetailLoading(true)
    setDetailError(null)
    const id = serverIdentity()
    fetchReportSourceDetail(
      range,
      range === 'custom' ? dates : undefined,
      kind === 'clients'
        ? { client: selected.row.id || '', origin }
        : { apiKey: selected.key, origin },
      controller.signal,
    ).then(data => {
      if (!alive || serverIdentity() !== id) return
      setDetailSummary(data)
    }).catch(err => {
      if (!alive || isAbort(err)) return
      setDetailError(errorText(err))
      setDetailSummary(null)
    }).finally(() => {
      if (alive) setDetailLoading(false)
    })
    return () => { alive = false; controller.abort() }
  }, [summary, selected?.key, kind, range, dates?.start, dates?.end, origin])

  const detail = useMemo(
    () => sourceDetailOf(detailSummary, kind, selected?.key || ''),
    [detailSummary, kind, selected?.key],
  )
  const tabs: Array<{ id: SourceKind; label: string }> = []
  if (hasClients) tabs.push({ id: 'clients', label: t('客户端') })
  if (hasIps) tabs.push({ id: 'clientIps', label: t('客户端 IP') })
  if (hasKeys) tabs.push({ id: 'apiKeys', label: t('API Key') })
  const visibleRows = expanded ? rows : rows.slice(0, 12)

  return (
    <DashboardCard icon='globe' title={t('调用来源透视')} subtitle={t('只统计已结束的生产请求')}>
      {error ? (
        <StateBlock tone='danger' text={t('读取报表失败：{error}', { error })} />
      ) : !summary ? (
        <StateBlock text={loading ? t('正在加载…') : t('所选范围内暂无请求')} />
      ) : rows.length === 0 ? (
        <StateBlock text={t('所选范围内暂无请求')} />
      ) : (
        <>
          {tabs.length > 1 ? (
            <SegmentedControl inCard options={tabs} value={kind} onChange={next => { setKind(next); setSelectedKey(null); setExpanded(false) }} />
          ) : null}
          <div style={{ marginTop: 8 }}>
            <SegmentedControl
              inCard
              options={[{ id: 'tokens', label: t('按 Token') }, { id: 'requests', label: t('按请求数') }]}
              value={sort}
              onChange={setSort}
            />
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 10 }}>
            {visibleRows.map(row => {
              const active = selected?.key === row.key
              return (
                <button
                  key={row.key}
                  type='button'
                  onClick={() => setSelectedKey(row.key)}
                  style={{
                    padding: '9px 11px',
                    borderRadius: 12,
                    border: active ? '1.5px solid var(--fc-primary)' : '1px solid var(--fc-divider)',
                    background: active ? 'var(--fc-inset)' : 'transparent',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 5,
                    textAlign: 'left',
                    cursor: 'pointer',
                    color: 'inherit',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5 }}>
                    <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: 600 }}>
                      {row.name}
                    </span>
                    <span className='fc-mono' style={{ fontWeight: 600 }}>
                      {sort === 'requests' ? t('{n} 次', { n: formatNumber(row.requests) }) : formatCompact(row.tokens)}
                    </span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <div style={{ flex: 1 }}><ShareMeter value={row.barWidth} /></div>
                    <span className='fc-mono' style={{ fontSize: 11, color: 'var(--fc-text-secondary)', width: 46, textAlign: 'right' }}>
                      {row.percentText}
                    </span>
                  </div>
                </button>
              )
            })}
            {rows.length > 12 ? (
              <button type='button' className='fc-btn is-tonal is-sm is-pill' style={{ alignSelf: 'center' }} onClick={() => setExpanded(v => !v)}>
                {expanded ? t('收起') : t('…还有 {n} 项', { n: rows.length - 12 })}
              </button>
            ) : null}
          </div>
          {selected ? (
            <div className='fc-inner-block' style={{ marginTop: 10, padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center' }}>
                <strong style={{ fontSize: 13, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {selected.name}
                </strong>
                <span style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)' }}>
                  {t('{n} 次请求', { n: formatNumber(selected.requests) })} · {formatCompact(selected.tokens)} · {formatCost(selected.costUsd, pricing.currency, pricing.exchangeRate)}
                </span>
              </div>
              {kind === 'clientIps' ? (
                <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>{t('该维度暂不支持细分明细')}</span>
              ) : detailLoading && !detailSummary ? (
                <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>{t('正在加载…')}</span>
              ) : detailError ? (
                <span style={{ fontSize: 12, color: 'var(--fc-danger, #ef4444)' }}>{t('读取明细失败')}：{detailError}</span>
              ) : detail.kind === 'none' ? (
                <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>{t('暂无细分记录')}</span>
              ) : detail.kind === 'ready' ? (
                <>
                  {!detail.complete ? (
                    <span style={{ fontSize: 11.5, color: 'var(--fc-warning, #f59e0b)' }}>
                      {kind === 'apiKeys' ? t('部分早期历史明细不完整，无法反推完整来源分布') : t('模型分布基于仍保留的请求日志明细统计')}
                    </span>
                  ) : null}
                  <div>
                    <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>{t('使用模型分布')}</div>
                    {detail.models.length === 0 ? (
                      <span style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)' }}>{t('暂无细分记录')}</span>
                    ) : detail.models.slice(0, 6).map((row, index) => {
                      const tokens = Number(row.totalTokens ?? row.tokens) || 0
                      const share = detail.tokens > 0 ? tokens / detail.tokens : 0
                      return (
                        <div key={`${row.model || row.label || index}-${index}`} style={{ display: 'flex', flexDirection: 'column', gap: 3, marginBottom: 5 }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 12 }}>
                            <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {String(row.label || row.model || t('未知模型'))}
                            </span>
                            <span className='fc-mono'>{formatCompact(tokens)} · {formatUsagePercent(share)}</span>
                          </div>
                          <ShareMeter value={share * 100} />
                        </div>
                      )
                    })}
                  </div>
                  {detail.sub.title && detail.sub.rows.length > 0 ? (
                    <div>
                      <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
                        {detail.sub.title === 'clients' ? t('来源客户端分布') : t('关联 API Key 分布')}
                      </div>
                      {detail.sub.rows.slice(0, 6).map((row, index) => {
                        const tokens = Number(row.totalTokens ?? row.tokens) || 0
                        const share = detail.tokens > 0 ? tokens / detail.tokens : 0
                        return (
                          <div key={`${row.filterValue || row.id || index}-${index}`} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, marginBottom: 4 }}>
                            <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {String(row.label || row.id || row.filterValue || t('未命名'))}
                            </span>
                            <span className='fc-mono' style={{ color: 'var(--fc-text-secondary)' }}>{formatCompact(tokens)} · {formatUsagePercent(share)}</span>
                          </div>
                        )
                      })}
                    </div>
                  ) : null}
                </>
              ) : null}
            </div>
          ) : null}
          <p style={{ margin: '6px 0 0', fontSize: 11, color: 'var(--fc-text-tertiary)', lineHeight: 1.5 }}>
            {t('只统计已结束的生产请求；失败请求仍计入请求数，Token 用量沿用现有成功请求口径。')}
          </p>
        </>
      )}
    </DashboardCard>
  )
}

/* ─── 报表整屏页 ───────────────────────────────────────── */

export function ReportSheet({ onClose }: { onClose: () => void }) {
  const { server, revision } = useStore()
  const [range, setRange] = useState<ReportRange>('7')
  const [customDates, setCustomDates] = useState<CustomDates>(() => defaultCustomDates())
  const [origin, setOrigin] = useState<ReportOrigin>('all')
  const [summary, setSummary] = useState<ReportSummary | null>(null)
  const [summaryLoading, setSummaryLoading] = useState(true)
  const [summaryError, setSummaryError] = useState<string | null>(null)
  // 「模型合并管理 / 提供商合并管理」抽屉由整页顶层持有：kind 决定用哪套规则与数据源，
  // 抽屉内容由 report 数据实时算，不和 DistSection 的局部状态耦合（避免重挂/丢事件）。
  const [mergeDialog, setMergeDialog] = useState<{ kind: MergeKind } | null>(null)
  const [modelRulesTop, setModelRulesTop] = useState<MergeRules>(() => readMergeRules('model'))
  const [providerRulesTop, setProviderRulesTop] = useState<MergeRules>(() => readMergeRules('provider'))
  const [credit, setCredit] = useState<ReportCreditReport | null>(null)
  const [creditLoading, setCreditLoading] = useState(true)
  const [creditError, setCreditError] = useState<string | null>(null)
  const [reloadTick, setReloadTick] = useState(0)

  const dates = range === 'custom' ? customDates : undefined

  useEffect(() => {
    if (!server?.base) return
    const controller = new AbortController()
    let alive = true
    const id = serverIdentity()
    setSummaryLoading(true)
    setSummaryError(null)
    fetchReportSummary({ range, dates, origin, signal: controller.signal })
      .then(data => {
        if (!alive || serverIdentity() !== id) return
        setSummary(data)
        if (data && (data.currency || data.exchangeRate || data.fx)) {
          syncPricingDisplay({ currency: data.currency, exchangeRate: data.exchangeRate, fx: data.fx })
        }
      })
      .catch(err => {
        if (!alive || isAbort(err)) return
        setSummary(null)
        setSummaryError(errorText(err))
      })
      .finally(() => {
        if (alive) setSummaryLoading(false)
      })
    return () => { alive = false; controller.abort() }
  }, [range, customDates.start, customDates.end, origin, revision, reloadTick, server?.base])

  useEffect(() => {
    if (!server?.base) return
    const controller = new AbortController()
    let alive = true
    const id = serverIdentity()
    setCreditLoading(true)
    setCreditError(null)
    fetchReportCredits(range, dates, controller.signal)
      .then(data => {
        if (!alive || serverIdentity() !== id) return
        setCredit(data)
      })
      .catch(err => {
        if (!alive || isAbort(err)) return
        setCredit(null)
        setCreditError(errorText(err))
      })
      .finally(() => {
        if (alive) setCreditLoading(false)
      })
    return () => { alive = false; controller.abort() }
  }, [range, customDates.start, customDates.end, revision, reloadTick, server?.base])

  const refresh = useCallback(() => {
    setReloadTick(tick => tick + 1)
  }, [])

  return (
    <div className='fc-plugin-store-overlay'>
      <CommonScaffold
        title={t('统计报表')}
        onBack={onClose}
        actions={<TonalIconButton icon='refresh' label={t('刷新')} disabled={summaryLoading && creditLoading} onClick={refresh} />}
      >
        <div className='fc-inner-block' style={{ padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div className='fc-report-chips'>
            {REPORT_RANGES.map(value => (
              <button
                key={value}
                type='button'
                className={`fc-report-chip ${range === value ? 'is-active' : ''}`}
                onClick={() => setRange(value)}
              >
                {t(RANGE_LABELS[value])}
              </button>
            ))}
          </div>
          {range === 'custom' ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <input
                type='date'
                className='fc-report-date'
                aria-label={t('开始日期')}
                value={customDates.start}
                onChange={event => setCustomDates(prev => updateCustomDates(prev, { start: event.target.value }))}
              />
              <span style={{ color: 'var(--fc-text-tertiary)' }}>—</span>
              <input
                type='date'
                className='fc-report-date'
                aria-label={t('结束日期')}
                value={customDates.end}
                onChange={event => setCustomDates(prev => updateCustomDates(prev, { end: event.target.value }))}
              />
            </div>
          ) : null}
          {summary?.hasLocalDirect || origin !== 'all' ? (
            <SegmentedControl
              inCard
              options={[
                { id: 'all', label: t('全部') },
                { id: 'gateway', label: t('网关') },
                { id: 'local_direct', label: t('本机直连') },
              ]}
              value={origin}
              onChange={setOrigin}
            />
          ) : null}
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
            <span>{summary ? `${summary.startDate || '—'} — ${summary.endDate || '—'}` : t('统计区间加载中')}</span>
            {summary?.overview?.unpricedRequests ? (
              <span>{t('另有 {n} 次未匹配到定价', { n: formatNumber(summary.overview.unpricedRequests) })}</span>
            ) : null}
          </div>
        </div>

        <OverviewSection summary={summary} loading={summaryLoading} error={summaryError} />
        <TrendSection summary={summary} loading={summaryLoading} error={summaryError} />
        <DistSection
          summary={summary}
          loading={summaryLoading}
          error={summaryError}
          modelRules={modelRulesTop}
          providerRules={providerRulesTop}
          onModelRulesChange={setModelRulesTop}
          onProviderRulesChange={setProviderRulesTop}
          onManageMerge={kind => setMergeDialog(prev => (prev ? null : { kind }))}
        />
        <HeatmapSection summary={summary} loading={summaryLoading} error={summaryError} />
        <CacheSection summary={summary} loading={summaryLoading} error={summaryError} />
        <CreditsSection report={credit} loading={creditLoading} error={creditError} />
        <RankSection summary={summary} loading={summaryLoading} error={summaryError} />
        <SourceSection
          summary={summary}
          loading={summaryLoading}
          error={summaryError}
          range={range}
          dates={dates}
          origin={origin}
        />
      </CommonScaffold>
      <MergeSheet
        open={mergeDialog !== null}
        kind={mergeDialog?.kind ?? 'model'}
        rawList={mergeDialog?.kind === 'provider' ? summary?.providers : summary?.models}
        rules={mergeDialog?.kind === 'provider' ? providerRulesTop : modelRulesTop}
        onChange={next => {
          if ((mergeDialog?.kind ?? 'model') === 'model') setModelRulesTop(next)
          else setProviderRulesTop(next)
        }}
        onClose={() => setMergeDialog(null)}
      />
    </div>
  )
}
