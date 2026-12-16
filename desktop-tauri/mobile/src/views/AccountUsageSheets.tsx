// G-16 / S-122 / S-123：用量窗口全览板、积分明细与今日消耗明细。
//
// 纯数据口径在 core/account-insights.ts 与 core/accounts-view.ts，这里只负责画。
// 复用 ui-shared/usage-readings、credit-expiry 的聚合 / 到期摘要，避免手机与桌面漂移。

import { useMemo, useState } from 'react'
import type { UsageRow } from '../core/api'
import {
  compactDurationText,
  creditExpiryBadgeText,
  creditRowsOf,
  exactResetLabel,
  formatResetCountdown,
  groupCreditRowsByDate,
  groupWindowsOf,
  isFullRow,
  isLongWindowCode,
  pickTopResetSummary,
  splitUsageRows,
  foldTitleText,
  usageModelQuotas,
  usageWindowsOf,
  type UsageWindowReading,
} from '../core/account-insights'
import {
  burnNumberText,
  dailyBurnSampleLabel,
  type DailyBurnSummary,
} from '../core/accounts-view'
import { formatDateTime, formatUsageNumber } from '../core/format'
import { usageDisplayOf } from '../core/usage'
import { t } from '../core/i18n'
import { BottomSheet, CommonCard, EmptyBlock, TonalChip } from '../ui/components'
import { usageAggregateOf, usageUnitLabel } from '../../../ui-shared/usage-readings'
import {
  creditExpirySummaryOf,
  creditExpiryText,
  expiringCreditsOf,
} from '../../../ui-shared/credit-expiry'

function usageObjectOf(row: UsageRow | null | undefined): Record<string, unknown> | null {
  if (!row) return null
  const nested = row.usage
  if (nested && typeof nested === 'object' && !Array.isArray(nested)) return nested as Record<string, unknown>
  return row as unknown as Record<string, unknown>
}

function clockText(ts: number): string {
  if (!Number.isFinite(ts) || ts <= 0) return '--:--'
  const date = new Date(ts)
  if (Number.isNaN(date.getTime())) return '--:--'
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

function windowValue(row: UsageWindowReading): string {
  return row.percentText || row.view
}

/** S-122：全部窗口恢复时间板（含受限模型）。 */
export function UsageWindowsBoardSheet({
  open,
  title,
  entry,
  now,
  onClose,
}: {
  open: boolean
  title: string
  entry: Record<string, unknown> | null
  now: number
  onClose: () => void
}) {
  const rows = useMemo(() => usageWindowsOf(entry, now), [entry, now])
  const models = useMemo(() => usageModelQuotas(entry), [entry])
  const groups = useMemo(() => groupWindowsOf(rows), [rows])
  const top = useMemo(() => pickTopResetSummary(rows, models, now), [rows, models, now])
  const lowModels = models.filter(model => model.percent !== null && model.percent < 20)
  const split = useMemo(() => splitUsageRows(rows), [rows])

  return (
    <BottomSheet open={open} title={title || t('全部窗口恢复时间')} onClose={onClose}>
      {top ? (
        <CommonCard>
          <div style={{ fontSize: 13.5, fontWeight: 700 }}>{t('最快恢复')}</div>
          <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--fc-primary)' }}>
            {formatResetCountdown(top.resetsAt, now).verbose}
          </div>
          <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>
            {t('预计 {time}', { time: exactResetLabel(top.resetsAt, now) })}
          </div>
          {top.multiple ? (
            <div style={{ fontSize: 11.5, color: 'var(--fc-warning)' }}>
              {t('多个窗口恢复时间不同，以最晚解除限制的窗口为准')}
            </div>
          ) : null}
        </CommonCard>
      ) : null}

      {groups.length === 0 ? (
        <EmptyBlock icon='clock' title={t('当前没有窗口读数')} />
      ) : (
        groups.map(group => (
          <CommonCard key={group.id}>
            <div style={{ fontSize: 13.5, fontWeight: 700 }}>{group.name || t('额度窗口')}</div>
            {group.rows.map(row => {
              const resetAt = isFullRow(row)
                ? null
                : row.constrainedByModel && isLongWindowCode(row.windowCode)
                  ? null
                  : row.constrainedByModel && row.modelResetsAt !== null
                    ? row.modelResetsAt
                    : row.resetsAt
              const reset = resetAt !== null ? formatResetCountdown(resetAt, now) : null
              const statusText = reset
                ? reset.short
                : row.constrainedByModel && isLongWindowCode(row.windowCode)
                  ? t('受限')
                  : isFullRow(row)
                    ? t('满额')
                    : '—'
              const exact = resetAt !== null ? exactResetLabel(resetAt, now) : ''
              return (
                <div
                  key={row.id}
                  className='fc-inner-block'
                  style={{ display: 'flex', flexDirection: 'column', gap: 4 }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <span style={{ fontSize: 12.5, fontWeight: 600 }}>
                      {row.window}
                      {row.aside ? ` · ${t('附加')}` : ''}
                    </span>
                    <span style={{ fontSize: 12.5, fontWeight: 700 }}>{windowValue(row)}</span>
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <span>{statusText}</span>
                    {exact ? <span>{t('预计 {time}', { time: exact })}</span> : null}
                  </div>
                  {row.tone === 'warn' ? (
                    <div style={{ fontSize: 11.5, color: 'var(--fc-warning)' }}>
                      {t('剩余不足 20%，注意额度')}
                    </div>
                  ) : null}
                  {row.constrainedByModel && row.modelResetsAt !== null ? (
                    <div style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)' }}>
                      {t('受模型配额限制')} · {formatResetCountdown(row.modelResetsAt, now).verbose}
                    </div>
                  ) : null}
                  {row.expiresAt !== null ? (
                    <div style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)' }}>
                      {t('到期 {date}', { date: formatDateTime(row.expiresAt) })}
                      {row.expiresAmount !== null ? ` · ${formatUsageNumber(row.expiresAmount)}` : ''}
                    </div>
                  ) : null}
                  {isFullRow(row) && !row.unlimited ? (
                    <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
                      {t('当前满额，无需等待恢复')}
                    </div>
                  ) : null}
                </div>
              )
            })}
            {group.rows.some(row => row.aside) && split.folds.length > 0 ? (
              <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
                {split.folds.map(fold => foldTitleText(fold)).join(t('、'))}
              </div>
            ) : null}
          </CommonCard>
        ))
      )}

      {lowModels.length > 0 ? (
        <CommonCard>
          <div style={{ fontSize: 13.5, fontWeight: 700 }}>{t('受限模型')}</div>
          {lowModels.map(model => {
            const reset = model.resetsAt !== null ? formatResetCountdown(model.resetsAt, now) : null
            return (
              <div
                key={model.id}
                style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, fontSize: 12 }}
              >
                <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {model.name}
                </span>
                <span style={{ display: 'flex', gap: 6, alignItems: 'center', flex: 'none' }}>
                  <TonalChip tone={model.tone === 'warn' ? 'warning' : 'neutral'}>
                    {model.percentText || model.view}
                  </TonalChip>
                  <span style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
                    {reset ? reset.short : '—'}
                  </span>
                </span>
              </div>
            )
          })}
        </CommonCard>
      ) : null}
    </BottomSheet>
  )
}

/** S-123：积分明细（积分包 / 流水 / 已用完或过期 / 7 天内到期 / 上次成功查询）+ 今日消耗明细。 */
export function CreditDetailSheet({
  open,
  title,
  row,
  dailyBurn,
  now,
  onClose,
  onRefresh,
  refreshing = false,
}: {
  open: boolean
  title: string
  row: UsageRow | null
  dailyBurn?: DailyBurnSummary | null
  now: number
  onClose: () => void
  onRefresh?: () => void
  refreshing?: boolean
}) {
  const [spentOpen, setSpentOpen] = useState(false)
  const entry = useMemo(() => usageObjectOf(row), [row])
  const display = useMemo(() => (row ? usageDisplayOf(row) : null), [row])
  const aggregate = useMemo(() => (entry ? usageAggregateOf(entry, t) : null), [entry])
  const creditRows = useMemo(() => creditRowsOf(entry, now), [entry, now])
  const activeRows = creditRows.filter(item => !item.spent)
  const spentRows = creditRows.filter(item => item.spent)
  const groups = useMemo(() => groupCreditRowsByDate(activeRows), [activeRows])
  const expirySummary = useMemo(() => {
    if (!entry) return null
    return creditExpirySummaryOf(expiringCreditsOf(entry, now), now)
  }, [entry, now])
  const expiryView = expirySummary
    ? creditExpiryText(expirySummary, t, formatUsageNumber, aggregate?.unit || '')
    : null
  const lastSuccessAt = Number(row?.lastSuccessAt) || 0
  const burnUnit = dailyBurn?.unit ? ` ${usageUnitLabel(dailyBurn.unit, t)}` : ''

  const renderCreditRow = (item: ReturnType<typeof creditRowsOf>[number], key: string | number) => {
    const badge = item.expiry ? creditExpiryBadgeText(item.expiry, now) : null
    const tone = item.tone === 'warn'
      ? 'var(--fc-warning)'
      : item.tone === 'bad'
        ? 'var(--fc-danger)'
        : item.tone === 'muted'
          ? 'var(--fc-text-tertiary)'
          : 'var(--fc-text)'
    return (
      <div key={key} className='fc-inner-block' style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, flexWrap: 'wrap' }}>
            {item.category ? <TonalChip tone={item.amount !== null && item.amount < 0 ? 'neutral' : 'primary'}>{item.category}</TonalChip> : null}
            <span style={{ fontSize: 12.5, fontWeight: 600, wordBreak: 'break-word' }}>{item.displayTitle}</span>
            {badge ? <TonalChip tone={badge.today ? 'warning' : 'neutral'}>{badge.text}</TonalChip> : null}
          </div>
          <span className='fc-mono' style={{ fontSize: 12.5, fontWeight: 700, color: tone, flex: 'none' }}>
            {item.view}
          </span>
        </div>
        {item.window || item.reasonNote || item.shortExpire ? (
          <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.45 }}>
            {[item.window, item.shortExpire, item.reasonNote].filter(Boolean).join(' · ')}
          </div>
        ) : null}
        {item.percent !== null ? (
          <div
            style={{
              height: 4,
              borderRadius: 999,
              background: 'var(--fc-inset)',
              overflow: 'hidden',
            }}
          >
            <div
              style={{
                width: `${Math.max(0, Math.min(100, item.percent))}%`,
                height: '100%',
                background: item.tone === 'warn' ? 'var(--fc-warning)' : 'var(--fc-primary)',
              }}
            />
          </div>
        ) : null}
      </div>
    )
  }

  const showBalance = Boolean(row && (display || aggregate || creditRows.length || lastSuccessAt))

  return (
    <BottomSheet open={open} title={title} onClose={onClose}>
      {dailyBurn ? (
        <CommonCard>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <div style={{ fontSize: 13.5, fontWeight: 700 }}>{t('今日消耗')}</div>
            {dailyBurn.status === 'sampling' ? (
              <TonalChip tone='neutral'>{t('仅 1 条基准')}</TonalChip>
            ) : dailyBurn.resets > 0 ? (
              <TonalChip tone='warning'>{t('略偏低')}</TonalChip>
            ) : dailyBurn.added > 0 ? (
              <TonalChip tone='success'>{t('已剔除入账 +{value}', { value: burnNumberText(dailyBurn.added) })}</TonalChip>
            ) : null}
          </div>
          {dailyBurn.status === 'sampling' ? (
            <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)', lineHeight: 1.5 }}>
              {t('已在 {time} 记录今日首查余额 {value}{unit}，下次刷新余额后即可算出今日消耗。', {
                time: clockText(dailyBurn.firstAt),
                value: burnNumberText(dailyBurn.firstBalance),
                unit: burnUnit,
              })}
            </div>
          ) : (
            <>
              <div className='fc-mono' style={{ fontSize: 20, fontWeight: 700, color: dailyBurn.used > 0 ? 'var(--fc-danger)' : 'var(--fc-text)' }}>
                {dailyBurn.used > 0 ? `-${burnNumberText(dailyBurn.used)}` : '0'}
                {burnUnit ? <span style={{ fontSize: 12, fontWeight: 500 }}>{burnUnit}</span> : null}
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', fontSize: 12, color: 'var(--fc-text-secondary)' }}>
                <span>{t('今日首查 · {time} {value}', { time: clockText(dailyBurn.firstAt), value: burnNumberText(dailyBurn.firstBalance) })}</span>
                <span>→</span>
                <span>{t('当前剩余 · {time} {value}', { time: clockText(dailyBurn.currentAt), value: burnNumberText(dailyBurn.currentBalance) })}</span>
              </div>
              {dailyBurn.resets > 0 ? (
                <div style={{ fontSize: 11.5, color: 'var(--fc-warning)', lineHeight: 1.45 }}>
                  {t('今日期间发生 {n} 次已用额度回落（套餐到期或重置），该时段消耗无法精算，当前数值略低于实际。', {
                    n: dailyBurn.resets,
                  })}
                </div>
              ) : null}
              <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', fontWeight: 600 }}>
                {t('采样记录')}
              </div>
              {dailyBurn.samples.length === 0 ? (
                <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>{t('暂无采样记录')}</div>
              ) : (
                dailyBurn.samples.map((sample, index) => (
                  <div
                    key={`${sample.at}-${index}`}
                    style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, fontSize: 11.5 }}
                  >
                    <span style={{ color: 'var(--fc-text-secondary)' }}>
                      {clockText(sample.at)} · {dailyBurnSampleLabel(sample.kind)}
                    </span>
                    <span className='fc-mono' style={{ color: 'var(--fc-text-tertiary)' }}>
                      {sample.kind === 'reset'
                        ? t('已跳过该段')
                        : sample.kind === 'unchanged'
                          ? t('未变化')
                          : sample.kind === 'first'
                            ? burnNumberText(sample.balance)
                            : `${sample.delta !== undefined && sample.delta > 0 ? '+' : ''}${sample.delta !== undefined ? burnNumberText(sample.delta) : ''} → ${burnNumberText(sample.balance)}`}
                    </span>
                  </div>
                ))
              )}
            </>
          )}
        </CommonCard>
      ) : null}

      {showBalance ? (
        <CommonCard>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <div style={{ fontSize: 13.5, fontWeight: 700 }}>{t('余额详情')}</div>
            {onRefresh ? (
              <button
                type='button'
                className='fc-btn is-sm is-tonal'
                disabled={refreshing}
                onClick={onRefresh}
              >
                {refreshing ? t('查询中…') : t('刷新余额')}
              </button>
            ) : null}
          </div>
          {display ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <div
                style={{
                  fontSize: 14,
                  fontWeight: 700,
                  color: display.tone === 'danger'
                    ? 'var(--fc-danger)'
                    : display.tone === 'warning'
                      ? 'var(--fc-warning)'
                      : 'var(--fc-primary)',
                }}
              >
                {display.summary}
              </div>
              {display.freshness ? (
                <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
                  {display.freshness}
                </div>
              ) : null}
              {display.messages.map((message, index) => (
                <div key={`${message}-${index}`} style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.45 }}>
                  {message}
                </div>
              ))}
            </div>
          ) : null}
          {aggregate ? (
            <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)' }}>
              {t('{label}：{value} {unit}', {
                label: aggregate.label,
                value: aggregate.unlimited ? '∞' : formatUsageNumber(aggregate.remaining ?? 0),
                unit: aggregate.unit,
              })}
            </div>
          ) : null}
          {lastSuccessAt > 0 ? (
            <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
              {t('上次成功查询：{time}', { time: formatDateTime(lastSuccessAt) })}
            </div>
          ) : null}
          {expiryView?.summary ? (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
              <TonalChip tone={expiryView.today ? 'warning' : 'primary'}>{expiryView.summary}</TonalChip>
              {expiryView.today ? <TonalChip tone='warning'>{expiryView.today}</TonalChip> : null}
            </div>
          ) : null}
        </CommonCard>
      ) : null}

      {!dailyBurn && !showBalance ? (
        <EmptyBlock icon='dollar' title={t('暂无积分明细')} />
      ) : null}

      {groups.map(group => (
        <CommonCard key={group.key}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <span style={{ fontSize: 13, fontWeight: 700 }}>{group.label}</span>
            {group.summaryText ? (
              <span style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>{group.summaryText}</span>
            ) : null}
          </div>
          {group.rows.map((item, index) => renderCreditRow(item, `${group.key}-${index}-${item.name}`))}
        </CommonCard>
      ))}

      {spentRows.length > 0 ? (
        <CommonCard>
          <button
            type='button'
            className='fc-btn is-sm'
            style={{ width: '100%', justifyContent: 'space-between' }}
            aria-expanded={spentOpen}
            onClick={() => setSpentOpen(open => !open)}
          >
            <span>{t('已用完 / 已过期')}</span>
            <span>{t('{count} 份', { count: spentRows.length })}</span>
          </button>
          {spentOpen
            ? spentRows.map((item, index) => renderCreditRow(item, `spent-${index}-${item.name}`))
            : null}
        </CommonCard>
      ) : null}
    </BottomSheet>
  )
}
