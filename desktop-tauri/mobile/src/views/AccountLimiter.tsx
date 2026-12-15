// 手机端「账号限制器」区块与条件编辑面板（G-15）。
//
// 字段与交互口径对齐桌面：
//   · accounts-dialog-limiter.tsx：条件组开关 / 与或连接 / 触发动作与范围 / 表达式文案 / 删除组。
//   · accounts-limiter-condition.tsx：额度来源 / 模型范围 / 限制指标 / 比较符与阈值 /
//     Token 单位（个·万·亿）/ 统计周期 / 窗口长度 / 累计起点·到期时间 / 重置时区 / 校验错误。
//   · accounts-limiter-model.ts：当前读数与条件文本。

import { useState } from 'react'
import { t } from '../core/i18n'
import {
  blankCondition,
  conditionText,
  expressionText,
  groupsOf,
  limiterConditionDraftOf,
  metricLabel,
  metricsFor,
  modelsOf,
  readingText,
  saveLimiterConditionDraft,
  sourceLabel,
  sourcesOf,
  type LimiterComparison,
  type LimiterCondition,
  type LimiterConditionDraft,
  type LimiterGroup,
  type LimiterJoin,
  type LimiterMetric,
  type LimiterReset,
  type LimiterSnapshot,
  type LimiterThresholdUnit,
  type QuotaSource,
} from '../core/account-limiter'
import type { Account } from '../core/api'
import { isCreditUnit, usageUnitLabel } from '../../../ui-shared/usage-readings'
import { BottomSheet, CommonSwitch, TonalChip } from '../ui/components'
import { GlyphIcon } from '../ui/icons'

const RESET_OPTIONS: Array<{ value: LimiterReset; label: () => string }> = [
  { value: 'fixed', label: () => t('固定周期') },
  { value: 'rolling', label: () => t('滚动窗口') },
  { value: 'daily', label: () => t('自然日') },
  { value: 'weekly', label: () => t('自然周') },
  { value: 'monthly', label: () => t('自然月') },
  { value: 'total', label: () => t('生效至到期累计（不自动回满）') },
]

const fieldLabelStyle = {
  fontSize: 12,
  color: 'var(--fc-text-secondary)',
  fontWeight: 600,
} as const

export function LimiterSection({
  account,
  provider,
  draft,
  onChange,
  snapshot,
  allowBalance = true,
  context = 'account',
  onRefresh,
  refreshing = false,
}: {
  account?: Account | null
  provider?: string
  draft: LimiterGroup[]
  onChange: (next: LimiterGroup[]) => void
  snapshot?: LimiterSnapshot | null
  allowBalance?: boolean
  context?: 'account' | 'batch'
  onRefresh?: () => void
  refreshing?: boolean
}) {
  const [editor, setEditor] = useState<{ group: number; condition: number; value: LimiterCondition } | null>(null)
  const providerId = account ? String(account.provider || '') : String(provider || '')
  const live = account ? (snapshot?.limiterStates?.[account.id] || []) : []
  const current = account ? groupsOf(account) : []

  const updateGroup = (index: number, patch: Partial<LimiterGroup>) => {
    onChange(draft.map((group, i) => i === index ? { ...group, ...patch } : group))
  }

  const newCondition = (): LimiterCondition => blankCondition(providerId)

  const saveCondition = (value: LimiterCondition) => {
    if (!editor) return
    if (editor.group < 0) {
      onChange([...draft, { enabled: true, action: 'skip', target: 'models', conditions: [value] }])
    } else {
      const group = draft[editor.group]
      if (!group) {
        setEditor(null)
        return
      }
      const conditions = group.conditions.slice()
      if (editor.condition < 0) conditions.push(value)
      else conditions[editor.condition] = value
      updateGroup(editor.group, { conditions })
    }
    setEditor(null)
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
        <button
          type='button'
          className='fc-btn is-sm is-tonal is-pill'
          onClick={() => setEditor({ group: -1, condition: -1, value: newCondition() })}
        >
          {t('＋ 添加限制')}
        </button>
        {account && allowBalance && onRefresh ? (
          <button
            type='button'
            className='fc-btn is-sm is-pill'
            disabled={refreshing}
            onClick={onRefresh}
          >
            {refreshing ? t('查询中…') : t('刷新套餐与额度')}
          </button>
        ) : null}
      </div>

      <p style={{ margin: 0, fontSize: 11.5, lineHeight: 1.5, color: 'var(--fc-text-tertiary)' }}>
        {t('每组共用一个触发动作；第二条条件起可选择「与／或」。与优先于或，下面会显示明确分组。各条件组独立生效。')}
      </p>

      {!draft.length ? (
        <div
          className='fc-inner-block'
          style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.5 }}
        >
          {t('还没有条件组：账号照常参与转发，不设置额度保护。')}
        </div>
      ) : null}

      {draft.map((group, index) => {
        const state = JSON.stringify(group) === JSON.stringify(current[index]) ? live[index] : undefined
        return (
          <div
            key={index}
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
              padding: 10,
              borderRadius: 'var(--fc-r-md)',
              background: 'var(--fc-inset)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <CommonSwitch
                checked={group.enabled}
                onChange={enabled => updateGroup(index, { enabled })}
              />
              <span style={{ fontSize: 13, fontWeight: 600 }}>{t('条件组 {n}', { n: index + 1 })}</span>
              {state ? (
                <TonalChip tone={!group.enabled ? 'neutral' : state.hit ? 'warning' : 'success'}>
                  {!group.enabled ? t('已停用') : state.hit ? t('已触发') : t('未触发')}
                </TonalChip>
              ) : null}
              <button
                type='button'
                className='fc-btn is-sm is-pill'
                style={{ marginLeft: 'auto' }}
                onClick={() => onChange(draft.filter((_, i) => i !== index))}
              >
                {t('删除组')}
              </button>
            </div>

            {group.conditions.map((condition, ci) => (
              <div
                key={ci}
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                  padding: '8px 10px',
                  borderRadius: 'var(--fc-r-md)',
                  background: 'var(--fc-card)',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  {ci > 0 ? (
                    <div style={{ width: 116 }}>
                      <div className='fc-batch-chips' style={{ gap: 4 }}>
                        {(['or', 'and'] as LimiterJoin[]).map(join => (
                          <button
                            key={join}
                            type='button'
                            className={`fc-filter-pill fc-batch-chip ${condition.join === join ? 'is-active' : ''}`}
                            onClick={() => updateGroup(index, {
                              conditions: group.conditions.map((item, i) =>
                                i === ci ? { ...item, join } : item),
                            })}
                          >
                            {join === 'and' ? t('与') : t('或')}
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <span style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>{t('当')}</span>
                  )}
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontSize: 12.5, wordBreak: 'break-word' }}>
                      {conditionText(condition, account, snapshot, providerId)}
                    </div>
                    {state ? (
                      <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', marginTop: 2 }}>
                        {t('当前：{value}', {
                          value: readingText(state.conditions[ci], condition, account, snapshot),
                        })}
                      </div>
                    ) : null}
                  </div>
                  <button
                    type='button'
                    className='fc-btn is-sm'
                    onClick={() => setEditor({ group: index, condition: ci, value: condition })}
                  >
                    {t('编辑')}
                  </button>
                  <button
                    type='button'
                    className='fc-btn is-sm'
                    disabled={group.conditions.length === 1}
                    onClick={() => updateGroup(index, {
                      conditions: group.conditions
                        .filter((_, i) => i !== ci)
                        .map((item, i) => i === 0 ? { ...item, join: 'or' } : item),
                    })}
                  >
                    {t('删除')}
                  </button>
                </div>
              </div>
            ))}

            <div>
              <button
                type='button'
                className='fc-btn is-sm is-tonal is-pill'
                onClick={() => setEditor({ group: index, condition: -1, value: newCondition() })}
              >
                {t('＋ 添加条件')}
              </button>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <span style={fieldLabelStyle}>{t('触发动作')}</span>
              <div className='fc-batch-chips'>
                {(['skip', 'disable'] as const).map(action => (
                  <button
                    key={action}
                    type='button'
                    className={`fc-filter-pill fc-batch-chip ${group.action === action ? 'is-active' : ''}`}
                    onClick={() => updateGroup(index, { action })}
                  >
                    {action === 'disable' ? t('禁用整个账号（手动恢复）') : t('跳过（自动恢复）')}
                  </button>
                ))}
              </div>
              {group.action === 'skip' ? (
                <div className='fc-batch-chips'>
                  {(['models', 'account'] as const).map(target => (
                    <button
                      key={target}
                      type='button'
                      className={`fc-filter-pill fc-batch-chip ${group.target === target ? 'is-active' : ''}`}
                      onClick={() => updateGroup(index, { target })}
                    >
                      {target === 'account' ? t('整个账号') : t('命中条件的模型')}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>

            <p
              style={{
                margin: 0,
                fontSize: 12,
                lineHeight: 1.5,
                color: 'var(--fc-text-secondary)',
                wordBreak: 'break-word',
              }}
            >
              {expressionText(group.conditions, account, snapshot, providerId)}
            </p>
          </div>
        )
      })}

      {!account ? (
        <p style={{ margin: 0, fontSize: 11.5, lineHeight: 1.5, color: 'var(--fc-text-tertiary)' }}>
          {context === 'batch'
            ? t('跨账号批量配置仅支持通用条件；套餐实例不能直接复制到其他账号。')
            : t('新建账号时可先配置通用余额或本地用量条件；创建并查出套餐后可在账号设置中按套餐细化。')}
        </p>
      ) : null}

      {editor ? (
        <LimiterConditionEditor
          key={`${editor.group}:${editor.condition}`}
          account={account}
          provider={providerId}
          value={editor.value}
          allowBalance={allowBalance}
          snapshot={snapshot}
          onSave={saveCondition}
          onClose={() => setEditor(null)}
        />
      ) : null}
    </div>
  )
}

export function LimiterConditionEditor({
  account,
  provider,
  value,
  allowBalance = true,
  snapshot,
  onSave,
  onClose,
}: {
  account?: Account | null
  provider?: string
  value: LimiterCondition
  allowBalance?: boolean
  snapshot?: LimiterSnapshot | null
  onSave: (condition: LimiterCondition) => void
  onClose: () => void
}) {
  const [draft, setDraft] = useState<LimiterConditionDraft>(() => limiterConditionDraftOf(value))
  const [error, setError] = useState('')
  const condition = draft.condition
  const providerId = account ? String(account.provider || '') : String(provider || '')

  const sources = sourcesOf(account, snapshot, providerId).filter(source =>
    (allowBalance || source.id === 'local')
    && (providerId !== 'codearts' || source.id === 'account' || isCreditUnit(source.unit || '')))
  if (condition.source && !sources.some(source => source.id === condition.sourceId)) {
    sources.push(condition.source)
  }
  const source: QuotaSource | undefined = sources.find(item => item.id === condition.sourceId)
  const aggregate = sources.find(item => item.id === 'account' && isCreditUnit(item.unit || ''))
  const plans = [...new Map(
    sources
      .filter(item => item.planId)
      .map(item => [item.planId as string, item.planName || (item.planId as string)]),
  ).entries()]
  const plan = source?.planId || ''
  const options = sources.filter(item => item.id === 'account' || (plan ? item.planId === plan : !item.planId))
  const local = condition.metric === 'tokens' || condition.metric === 'requests'
  const convertedThreshold = Number(draft.threshold)
    * (draft.unit === 'yi' ? 100_000_000 : draft.unit === 'wan' ? 10_000 : 1)
  const thresholdPreview = condition.metric === 'tokens' && draft.unit !== 'unit'
    && draft.threshold.trim() && Number.isSafeInteger(convertedThreshold) && convertedThreshold > 0
    ? Number(convertedThreshold).toLocaleString('en-US')
    : ''
  const aggregateView = aggregate?.unlimited
    ? t('不限')
    : aggregate?.remaining == null
      ? t('暂无读数')
      : `${Number(aggregate.remaining).toLocaleString()} ${t('积分')}`

  const modelOptions = source?.models?.length
    ? source.models.map(model => ({ value: model, label: model }))
    : modelsOf(snapshot, providerId)
  for (const model of condition.models) {
    if (!modelOptions.some(option => option.value === model)) modelOptions.push({ value: model, label: model })
  }
  const metrics = [...new Set([...metricsFor(source), condition.metric])]
    .filter(metric => providerId !== 'codearts' || (metric !== 'tokens' && metric !== 'requests'))

  const update = (next: Partial<LimiterCondition>) => {
    setError('')
    setDraft(current => ({ ...current, condition: { ...current.condition, ...next } }))
  }

  const selectSource = (id: string) => {
    const nextSource = sources.find(item => item.id === id)
    if (!nextSource) return
    const metric: LimiterMetric = nextSource.localOnly || nextSource.localEstimate
      ? 'tokens'
      : metricsFor(nextSource)[0]
    const threshold = metric === 'tokens'
      ? nextSource.total || 500_000
      : metric.endsWith('percent')
        ? 5
        : 1
    const comparison: LimiterComparison = metric.startsWith('remaining') ? 'lte' : 'gte'
    setDraft(limiterConditionDraftOf({
      ...condition,
      sourceId: id,
      source: nextSource,
      models: nextSource.models?.length === 1 ? nextSource.models.slice() : [],
      metric,
      comparison,
      threshold,
      window: nextSource.window || { reset: 'daily', utcOffsetMinutes: null },
    }))
    setError('')
  }

  const save = () => {
    const result = saveLimiterConditionDraft(draft, source || null)
    if ('error' in result) {
      setError(result.error)
      return
    }
    onSave(result.condition)
  }

  const setReset = (reset: LimiterReset) => {
    update({ window: { ...(condition.window || { reset: 'daily' }), reset } })
  }

  const setZone = (zone: 'local' | 'beijing' | 'utc') => {
    update({
      window: {
        ...(condition.window || { reset: 'daily' }),
        reset: condition.window?.reset || 'daily',
        utcOffsetMinutes: zone === 'beijing' ? 480 : zone === 'utc' ? 0 : null,
      },
    })
  }

  const footer = (
    <>
      <button type='button' className='fc-btn' style={{ flex: 1 }} onClick={onClose}>
        {t('取消')}
      </button>
      <button type='button' className='fc-btn is-primary' style={{ flex: 1.4 }} onClick={save}>
        {t('保存条件')}
      </button>
    </>
  )

  return (
    <BottomSheet open title={t('编辑限制条件')} onClose={onClose} footer={footer}>
      {plans.length ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span style={fieldLabelStyle}>{t('套餐')}</span>
          <div className='fc-batch-chips'>
            <button
              type='button'
              className={`fc-filter-pill fc-batch-chip ${!plan ? 'is-active' : ''}`}
              onClick={() => {
                const next = sources.find(item => !item.planId)
                if (next) selectSource(next.id)
              }}
            >
              {t('通用额度／本地保护')}
            </button>
            {plans.map(([id, label]) => (
              <button
                key={id}
                type='button'
                className={`fc-filter-pill fc-batch-chip ${plan === id ? 'is-active' : ''}`}
                onClick={() => {
                  const next = sources.find(item => item.planId === id)
                  if (next) selectSource(next.id)
                }}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      ) : null}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <span style={fieldLabelStyle}>{t('额度来源')}</span>
        <div className='fc-batch-chips'>
          {options.map(item => (
            <button
              key={item.id}
              type='button'
              className={`fc-filter-pill fc-batch-chip ${condition.sourceId === item.id ? 'is-active' : ''}`}
              onClick={() => selectSource(item.id)}
            >
              {sourceLabel(item, item.id)}
            </button>
          ))}
        </div>
      </div>

      {aggregate ? (
        <div className='fc-inner-block' style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>{t('总积分')}</span>
            <span style={{ fontSize: 13, fontWeight: 700 }}>{aggregateView}</span>
            <button
              type='button'
              className='fc-btn is-sm is-pill'
              disabled={source?.id === aggregate.id && condition.metric === 'remaining'}
              onClick={() => selectSource(aggregate.id)}
            >
              {t('按总积分设置限制')}
            </button>
          </div>
          <p style={{ margin: 0, fontSize: 11.5, lineHeight: 1.5, color: 'var(--fc-text-tertiary)' }}>
            {t('总积分是当前可用积分的汇总，与余额列一致；不重复累加汇总行，不包含 Token、次数或其他单位的额度。')}
          </p>
        </div>
      ) : null}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <span style={fieldLabelStyle}>{t('模型范围')}</span>
        {condition.models.length ? (
          <div className='fc-batch-chips'>
            {condition.models.map(model => (
              <button
                key={model}
                type='button'
                className='fc-filter-pill fc-batch-chip is-active'
                onClick={() => update({ models: condition.models.filter(item => item !== model) })}
              >
                {model} ×
              </button>
            ))}
          </div>
        ) : (
          <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
            {source?.models?.length ? t('该额度中的全部模型') : t('全部模型')}
          </div>
        )}
        {modelOptions.length ? (
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 2,
              maxHeight: 180,
              overflowY: 'auto',
              padding: 6,
              borderRadius: 'var(--fc-r-md)',
              background: 'var(--fc-inset)',
            }}
          >
            {modelOptions.map(option => {
              const checked = condition.models.includes(option.value)
              return (
                <button
                  key={option.value}
                  type='button'
                  onClick={() => update({
                    models: checked
                      ? condition.models.filter(model => model !== option.value)
                      : [...condition.models, option.value],
                  })}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    border: 0,
                    background: 'transparent',
                    padding: '6px 4px',
                    textAlign: 'left',
                    color: 'inherit',
                    cursor: 'pointer',
                  }}
                >
                  <span className={`fc-select-dot ${checked ? 'is-selected' : ''}`} aria-hidden='true'>
                    {checked ? <GlyphIcon name='check' size={12} /> : null}
                  </span>
                  <span
                    style={{
                      fontSize: 12.5,
                      minWidth: 0,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {option.label}
                  </span>
                </button>
              )
            })}
          </div>
        ) : null}
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <span style={fieldLabelStyle}>{t('限制指标')}</span>
        <div className='fc-batch-chips'>
          {metrics.map(metric => (
            <button
              key={metric}
              type='button'
              className={`fc-filter-pill fc-batch-chip ${condition.metric === metric ? 'is-active' : ''}`}
              onClick={() => {
                if (metric === condition.metric) return
                update({
                  metric,
                  comparison: metric.startsWith('remaining') ? 'lte' : 'gte',
                })
                setDraft(current => ({ ...current, threshold: '', unit: 'unit' }))
              }}
            >
              {metricLabel(metric)}
            </button>
          ))}
        </div>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <span style={fieldLabelStyle}>{t('触发条件')}</span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <div className='fc-batch-chips' style={{ flex: 'none' }}>
            {(['lt', 'lte', 'gte'] as LimiterComparison[]).map(cmp => (
              <button
                key={cmp}
                type='button'
                className={`fc-filter-pill fc-batch-chip ${condition.comparison === cmp ? 'is-active' : ''}`}
                onClick={() => update({ comparison: cmp })}
              >
                {cmp === 'lt' ? '<' : cmp === 'lte' ? '≤' : '≥'}
              </button>
            ))}
          </div>
          <input
            type='number'
            min={0}
            className='fc-input'
            style={{ width: 130, flex: 'none' }}
            value={draft.threshold}
            onChange={event => setDraft({ ...draft, threshold: event.target.value })}
            placeholder={t('阈值')}
            aria-label={t('阈值')}
          />
          {condition.metric === 'tokens' ? (
            <div className='fc-batch-chips' style={{ flex: 'none' }}>
              {(['unit', 'wan', 'yi'] as LimiterThresholdUnit[]).map(unit => (
                <button
                  key={unit}
                  type='button'
                  className={`fc-filter-pill fc-batch-chip ${draft.unit === unit ? 'is-active' : ''}`}
                  onClick={() => setDraft({ ...draft, unit })}
                >
                  {unit === 'yi' ? t('亿') : unit === 'wan' ? t('万') : t('个')}
                </button>
              ))}
            </div>
          ) : (
            <span style={{ fontSize: 12, color: 'var(--fc-text-tertiary)' }}>
              {condition.metric.endsWith('percent')
                ? '%'
                : condition.metric === 'requests'
                  ? t('次')
                  : usageUnitLabel(source?.unit || '', t)}
            </span>
          )}
        </div>
        {thresholdPreview ? (
          <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
            {t('实际阈值：{value} Token', { value: thresholdPreview })}
          </div>
        ) : null}
      </div>

      {local ? (
        <>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span style={fieldLabelStyle}>{t('统计周期')}</span>
            <div className='fc-batch-chips'>
              {RESET_OPTIONS.map(option => (
                <button
                  key={option.value}
                  type='button'
                  className={`fc-filter-pill fc-batch-chip ${(condition.window?.reset || 'daily') === option.value ? 'is-active' : ''}`}
                  onClick={() => setReset(option.value)}
                >
                  {option.label()}
                </button>
              ))}
            </div>
          </div>

          {condition.window?.reset === 'fixed' || condition.window?.reset === 'rolling' ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={fieldLabelStyle}>{t('窗口长度')}</span>
              <input
                type='number'
                min={1 / 60}
                max={744}
                step='any'
                className='fc-input'
                style={{ width: 120 }}
                value={draft.period}
                onChange={event => setDraft({ ...draft, period: event.target.value })}
              />
              <span style={{ fontSize: 12, color: 'var(--fc-text-tertiary)' }}>{t('小时')}</span>
            </div>
          ) : null}

          {condition.window?.reset === 'total' || condition.window?.reset === 'fixed' ? (
            <>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <span style={fieldLabelStyle}>{t('累计起点')}</span>
                <input
                  type='datetime-local'
                  className='fc-input'
                  value={draft.anchor}
                  onChange={event => setDraft({ ...draft, anchor: event.target.value })}
                />
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <span style={fieldLabelStyle}>{t('到期时间')}</span>
                <input
                  type='datetime-local'
                  className='fc-input'
                  value={draft.end}
                  onChange={event => setDraft({ ...draft, end: event.target.value })}
                />
              </div>
            </>
          ) : null}

          {['daily', 'weekly', 'monthly'].includes(condition.window?.reset || 'daily') ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <span style={fieldLabelStyle}>{t('重置时区')}</span>
              <div className='fc-batch-chips'>
                {(['local', 'beijing', 'utc'] as const).map(zone => {
                  const active = zone === 'beijing'
                    ? condition.window?.utcOffsetMinutes === 480
                    : zone === 'utc'
                      ? condition.window?.utcOffsetMinutes === 0
                      : condition.window?.utcOffsetMinutes !== 480 && condition.window?.utcOffsetMinutes !== 0
                  return (
                    <button
                      key={zone}
                      type='button'
                      className={`fc-filter-pill fc-batch-chip ${active ? 'is-active' : ''}`}
                      onClick={() => setZone(zone)}
                    >
                      {zone === 'beijing'
                        ? t('北京时间（UTC+8）')
                        : zone === 'utc'
                          ? 'UTC'
                          : t('服务器本地时区')}
                    </button>
                  )
                })}
              </div>
            </div>
          ) : null}
        </>
      ) : null}

      <p style={{ margin: 0, fontSize: 11.5, lineHeight: 1.5, color: 'var(--fc-text-tertiary)' }}>
        {local
          ? t('本地统计只包含经过本网关的请求，不等于上游账单；清理请求日志不会清零。套餐选择用于限定保护范围，不会强制上游扣指定套餐。')
          : t('按上游额度查询的读数判定；模型共用同一个额度池时，选择模型不会拆分该池余额。')}
      </p>
      {local && modelOptions.length > 0 ? (
        <p style={{ margin: 0, fontSize: 11.5, lineHeight: 1.5, color: 'var(--fc-text-tertiary)' }}>
          {t('选中多个模型时，每个模型单独累计、单独比较阈值；不合并用量。')}
        </p>
      ) : null}
      {source?.localEstimate ? (
        <p style={{ margin: 0, fontSize: 11.5, lineHeight: 1.5, color: 'var(--fc-warning)' }}>
          {t('上游没有提供此额度的分桶用量，当前使用本地估算保护；在其他客户端产生的消耗不会计入。')}
        </p>
      ) : null}
      {source?.channel && source.channel !== String(account?.quotaChannel || account?.zcodePlan || '') ? (
        <p style={{ margin: 0, fontSize: 11.5, lineHeight: 1.5, color: 'var(--fc-warning)' }}>
          {t('此额度不属于账号当前使用的通道，切换到对应通道后才参与判定。')}
        </p>
      ) : null}
      {error ? (
        <div role='alert' style={{ color: 'var(--fc-danger)', fontSize: 12.5, fontWeight: 600, lineHeight: 1.5 }}>
          {error}
        </div>
      ) : null}
    </BottomSheet>
  )
}
