import { useEffect, useMemo, useState } from 'react'
import { fetchUserAgentPresets } from '../core/api'
import {
  ACCOUNT_CONCURRENCY_MAX,
  ACCOUNT_RPM_MAX,
  ACCOUNT_RPM_WAIT_DEFAULT,
  ACCOUNT_RPM_WAIT_MAX,
  USAGE_QUERY_DEFAULT_TIMEOUT,
  USAGE_QUERY_MAX_RETRIES,
  USAGE_QUERY_MAX_TIMEOUT,
  USAGE_QUERY_MIN_TIMEOUT,
  initialAddAccountSettingsDraft,
  usageDraftIsDefault,
  type AddAccountSettingsDraft,
  type UsageIntervalUnit,
  type UsageScheduleMode,
} from '../core/accounts-settings'
import type { LimiterGroup } from '../core/account-limiter'
import { balanceSpecOf, type BalanceFieldKey } from '../core/account-credentials'
import { t } from '../core/i18n'
import { store } from '../core/store'
import { CommonCard, CommonSwitch, SegmentedControl } from '../ui/components'
import { GlyphIcon } from '../ui/icons'
import { PickerSheet, PickerTrigger } from '../ui/pickers'
import { AccountProxyFields } from './accounts-proxy-form'
import { LimiterSection } from './AccountLimiter'
import type { ProxyDraft } from '../core/accounts-proxy'

type PaneId = 'forwarding' | 'query' | 'limiter' | 'network'

const BALANCE_FIELD_LABELS: Record<BalanceFieldKey, string> = {
  accessToken: '访问令牌',
  userId: '用户 ID',
  username: '用户名',
  password: '密码',
  token: '令牌',
}

export function balanceQueryValuesOf(
  scheme: string | undefined,
  values: Record<string, string>,
): Record<string, string> | null {
  const spec = balanceSpecOf(scheme)
  if (!spec || !spec.fields.length) return null
  const out: Record<string, string> = {}
  for (const field of spec.fields) {
    const value = String(values[field.key] ?? '').trim()
    if (value) out[field.key] = value
  }
  return Object.keys(out).length ? out : null
}

export function addSettingsDraftDirty(draft: AddAccountSettingsDraft): boolean {
  const initial = initialAddAccountSettingsDraft()
  return draft.enabled !== initial.enabled
    || draft.allowRouteSkip !== initial.allowRouteSkip
    || draft.maxConcurrentInput.trim() !== initial.maxConcurrentInput
    || draft.maxRpmInput.trim() !== initial.maxRpmInput
    || draft.rpmWaitInput.trim() !== initial.rpmWaitInput
    || Boolean(draft.userAgent.trim())
    || !usageDraftIsDefault(draft.usage)
    || draft.limiterGroups.length > 0
    || draft.proxyDirty
}

export function AddAccountSettingsPanel({
  draft,
  onChange,
  proxyDraft,
  onProxyDraftChange,
  uaEditable,
  provider,
  supportsUsage = true,
  balanceScheme,
  balanceQueryValues = {},
  onBalanceQueryValuesChange,
}: {
  draft: AddAccountSettingsDraft
  onChange: (next: AddAccountSettingsDraft) => void
  proxyDraft: ProxyDraft
  onProxyDraftChange: (next: ProxyDraft) => void
  uaEditable: boolean
  provider?: string
  supportsUsage?: boolean
  balanceScheme?: string
  balanceQueryValues?: Record<string, string>
  onBalanceQueryValuesChange?: (next: Record<string, string>) => void
}) {
  const [open, setOpen] = useState(false)
  const [pane, setPane] = useState<PaneId>('forwarding')
  const [uaPresets, setUaPresets] = useState<Array<{ id: string; name: string; ua: string }>>([])
  const [uaPickerOpen, setUaPickerOpen] = useState(false)

  useEffect(() => {
    if (!uaEditable) return
    let alive = true
    fetchUserAgentPresets()
      .then(list => {
        if (alive) setUaPresets(list)
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [uaEditable])

  const balanceSpec = balanceSpecOf(balanceScheme)
  const dirty = addSettingsDraftDirty(draft) || Boolean(Object.values(balanceQueryValues).some(v => v.trim()))

  const patch = (next: Partial<AddAccountSettingsDraft>) => onChange({ ...draft, ...next })
  const patchUsage = (next: Partial<AddAccountSettingsDraft['usage']>) => {
    onChange({ ...draft, usage: { ...draft.usage, ...next } })
  }

  const uaPresetName = uaPresets.find(item => item.ua === draft.userAgent.trim())?.name

  const paneOptions: Array<{ id: PaneId; label: string }> = [
    { id: 'forwarding', label: t('转发行为') },
    { id: 'query', label: t('查询设置') },
    { id: 'limiter', label: t('限制器') },
    { id: 'network', label: t('网络') },
  ]

  return (
    <CommonCard>
      <button
        type='button'
        onClick={() => setOpen(value => !value)}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          width: '100%',
          border: 0,
          background: 'transparent',
          padding: 0,
          cursor: 'pointer',
          color: 'inherit',
          textAlign: 'left',
        }}
      >
        <GlyphIcon name='sliders' size={17} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 13.5, fontWeight: 700 }}>{t('高级设置（可选）')}</div>
          <div style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)', marginTop: 2 }}>
            {t('转发行为、查询设置、限制器与网络代理，创建后也可在账号详情中修改')}
          </div>
        </div>
        {dirty ? (
          <span className='fc-chip tone-primary' style={{ fontSize: 11 }}>{t('已配置')}</span>
        ) : null}
        <GlyphIcon name={open ? 'chevron-down' : 'chevron-right'} size={16} />
      </button>

      {open ? (
        <>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {paneOptions.map(option => (
              <button
                key={option.id}
                type='button'
                className={`fc-filter-pill ${pane === option.id ? 'is-active' : ''}`}
                onClick={() => setPane(option.id)}
              >
                {option.label}
              </button>
            ))}
          </div>

          {pane === 'forwarding' ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                <div>
                  <div style={{ fontSize: 12.5, fontWeight: 600 }}>{t('启用账号')}</div>
                  <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
                    {t('关闭后不参与转发，余额查询不受影响。')}
                  </div>
                </div>
                <CommonSwitch checked={draft.enabled} onChange={next => patch({ enabled: next })} />
              </div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                <div>
                  <div style={{ fontSize: 12.5, fontWeight: 600 }}>{t('失败后允许换号')}</div>
                  <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.45 }}>
                    {t('关闭后，该账号转发失败时返回本次错误，不再顺延其他账号。禁用、无凭证和限制器等保护仍生效。')}
                  </div>
                </div>
                <CommonSwitch
                  checked={draft.allowRouteSkip}
                  onChange={next => patch({ allowRouteSkip: next })}
                />
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)', fontWeight: 600 }}>
                    {t('并发上限')}
                  </span>
                  <input
                    type='number'
                    min={0}
                    max={ACCOUNT_CONCURRENCY_MAX}
                    step={1}
                    className='fc-input'
                    value={draft.maxConcurrentInput}
                    onChange={e => patch({ maxConcurrentInput: e.target.value })}
                  />
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)', fontWeight: 600 }}>
                    {t('请求速率上限（RPM）')}
                  </span>
                  <input
                    type='number'
                    min={0}
                    max={ACCOUNT_RPM_MAX}
                    step={1}
                    className='fc-input'
                    value={draft.maxRpmInput}
                    onChange={e => patch({ maxRpmInput: e.target.value })}
                  />
                </div>
              </div>
              {Number(draft.maxRpmInput) > 0 ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)', fontWeight: 600 }}>
                    {t('超速最长等待（秒）')}
                  </span>
                  <input
                    type='number'
                    min={0}
                    max={ACCOUNT_RPM_WAIT_MAX}
                    step={1}
                    className='fc-input'
                    value={draft.rpmWaitInput}
                    placeholder={String(ACCOUNT_RPM_WAIT_DEFAULT)}
                    onChange={e => patch({ rpmWaitInput: e.target.value })}
                  />
                  <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
                    {t('可用账号均达速率上限时的最长排队时长；填 0 表示不等待，直接返回 429。')}
                  </div>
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
                      value={draft.userAgent}
                      onChange={e => patch({ userAgent: e.target.value })}
                      placeholder={t('留空使用提供商默认值')}
                    />
                    <button
                      type='button'
                      className='fc-btn is-sm is-pill'
                      disabled={!uaPresets.length}
                      onClick={() => setUaPickerOpen(true)}
                    >
                      {uaPresetName || t('预置')}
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
                    value={draft.userAgent}
                    onSelect={ua => patch({ userAgent: ua })}
                    onClose={() => setUaPickerOpen(false)}
                  />
                </div>
              ) : (
                <div className='fc-inner-block' style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
                  {t('该提供商使用固定客户端请求标识，暂不支持自定义 User-Agent。')}
                </div>
              )}
            </div>
          ) : null}

          {pane === 'query' ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {supportsUsage ? (
                <>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                    <div>
                      <div style={{ fontSize: 12.5, fontWeight: 600 }}>{t('自动查询余额')}</div>
                      <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
                        {t('按间隔自动刷新余额读数；默认 10 分钟')}
                      </div>
                    </div>
                    <CommonSwitch
                      checked={draft.usage.enabled}
                      onChange={next => patchUsage({ enabled: next })}
                    />
                  </div>
                  {draft.usage.enabled ? (
                    <>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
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
                            value={draft.usage.intervalInput}
                            onChange={e => patchUsage({ intervalInput: e.target.value })}
                          />
                          <div style={{ flex: 1 }}>
                            <SegmentedControl<UsageIntervalUnit>
                              inCard
                              options={[
                                { id: 'seconds', label: t('秒') },
                                { id: 'minutes', label: t('分钟') },
                                { id: 'hours', label: t('小时') },
                              ]}
                              value={draft.usage.unit}
                              onChange={unit => patchUsage({ unit })}
                            />
                          </div>
                        </div>
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)', fontWeight: 600 }}>
                          {t('调度模式')}
                        </span>
                        <SegmentedControl<UsageScheduleMode>
                          inCard
                          options={[
                            { id: 'global', label: t('遵循全局策略') },
                            { id: 'fixed', label: t('严格固定间隔') },
                          ]}
                          value={draft.usage.scheduleMode}
                          onChange={scheduleMode => patchUsage({ scheduleMode })}
                        />
                      </div>
                    </>
                  ) : null}
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                      <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)', fontWeight: 600 }}>
                        {t('整轮查询时限（秒）')}
                      </span>
                      <input
                        type='number'
                        min={USAGE_QUERY_MIN_TIMEOUT}
                        max={USAGE_QUERY_MAX_TIMEOUT}
                        step={1}
                        className='fc-input'
                        placeholder={String(USAGE_QUERY_DEFAULT_TIMEOUT)}
                        value={draft.usage.timeoutInput}
                        onChange={e => patchUsage({ timeoutInput: e.target.value })}
                      />
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                      <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)', fontWeight: 600 }}>
                        {t('失败重试次数')}
                      </span>
                      <input
                        type='number'
                        min={0}
                        max={USAGE_QUERY_MAX_RETRIES}
                        step={1}
                        className='fc-input'
                        value={draft.usage.retriesInput}
                        onChange={e => patchUsage({ retriesInput: e.target.value })}
                      />
                    </div>
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.45 }}>
                    {t('只重试临时故障；次数与整轮时间上限任一用尽即停止，凭证错误不重试。')}
                  </div>
                </>
              ) : (
                <div className='fc-inner-block' style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
                  {t('该提供商未申报余额查询能力，可仅填写查询设置。')}
                </div>
              )}
              {balanceSpec && balanceSpec.fields.length ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)', fontWeight: 600 }}>
                    {t('查询凭证')}
                  </span>
                  {balanceSpec.fields.map(field => (
                    <div key={field.key} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                      <span style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
                        {t(BALANCE_FIELD_LABELS[field.key])}
                      </span>
                      <input
                        type={field.secret ? 'password' : 'text'}
                        className='fc-input fc-mono'
                        autoComplete='off'
                        value={balanceQueryValues[field.key] || ''}
                        onChange={e => onBalanceQueryValuesChange?.({
                          ...balanceQueryValues,
                          [field.key]: e.target.value,
                        })}
                      />
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}

          {pane === 'limiter' ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <LimiterSection
                provider={provider || ''}
                draft={draft.limiterGroups as LimiterGroup[]}
                onChange={next => patch({ limiterGroups: next })}
                allowBalance={supportsUsage}
              />
              <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.5 }}>
                {t('没有规则或全部停用时不限制；跳过后自动恢复，禁用后需手动启用。')}
              </div>
            </div>
          ) : null}


          {pane === 'network' ? (
            <AccountProxyFields
              draft={proxyDraft}
              onChange={next => {
                onProxyDraftChange(next)
                patch({ proxyDirty: next.mode !== 'system' })
              }}
              idPrefix='add-account-proxy'
              allowSystemImport
            />
          ) : null}
        </>
      ) : null}
    </CommonCard>
  )
}
