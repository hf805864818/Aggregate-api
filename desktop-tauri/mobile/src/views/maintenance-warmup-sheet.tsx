import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  fetchWarmupConfig,
  saveWarmupConfig,
  type ProviderWarmupRule,
  type WarmupConfig,
  type WarmupProviderOption,
  type WarmupScheduleMode,
  type WarmupWindowTarget,
} from '../core/maintenance-api'
import {
  buildWarmupSaveBody,
  defaultWarmupRule,
  normalizeWarmupConfig,
  validateWarmupConfig,
  type WarmupValidationError,
} from '../core/maintenance-model'
import { t } from '../core/i18n'
import {
  BottomSheet,
  CommonCard,
  CommonSwitch,
  EmptyBlock,
  SearchField,
  SegmentedControl,
  TonalChip,
} from '../ui/components'
import { PickerSheet, PickerTrigger } from '../ui/pickers'

const WEEKDAYS = [
  { day: 1, key: '周一' },
  { day: 2, key: '周二' },
  { day: 3, key: '周三' },
  { day: 4, key: '周四' },
  { day: 5, key: '周五' },
  { day: 6, key: '周六' },
  { day: 0, key: '周日' },
] as const
const HOUR_PRESETS = [5, 6, 12, 24] as const

function weekdayLabel(day: number): string {
  switch (day) {
    case 1: return t('周一')
    case 2: return t('周二')
    case 3: return t('周三')
    case 4: return t('周四')
    case 5: return t('周五')
    case 6: return t('周六')
    default: return t('周日')
  }
}

function matchesProviderSearch(provider: WarmupProviderOption, keyword: string): boolean {
  if (!keyword) return true
  if (provider.label.toLowerCase().includes(keyword)) return true
  if (provider.id.toLowerCase().includes(keyword)) return true
  if (provider.accounts.some(acc => acc.name.toLowerCase().includes(keyword))) return true
  return provider.groups.some(group =>
    group.name.toLowerCase().includes(keyword)
    || group.id.toLowerCase().includes(keyword)
    || group.defaultModel.toLowerCase().includes(keyword)
    || group.models.some(model => model.toLowerCase().includes(keyword)),
  )
}

function validationMessage(error: WarmupValidationError): string {
  switch (error) {
    case 'providers': return t('请至少启用一个提供商并勾选要预热的配额分组')
    case 'weeklyDays': return t('按周执行时请至少选择一个星期')
    case 'prompt': return t('预热提示词不能超过 200 个字符')
    case 'runTime': return t('请填写有效的执行时间（HH:MM）')
    case 'everyDays': return t('每隔天数必须在 1–30 之间')
    case 'everyHours':
    case 'cooldownHours': return t('间隔小时必须在 1–168 之间')
  }
}

type ModelPickerState = {
  providerId: string
  groupId: string
  groupName: string
  options: string[]
  value: string
}

export function MaintenanceWarmupSheet({
  onClose,
  onSaved,
}: {
  onClose: () => void
  onSaved: () => void
}) {
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [providers, setProviders] = useState<WarmupProviderOption[]>([])
  const [draft, setDraft] = useState<WarmupConfig | null>(null)
  const [search, setSearch] = useState('')
  const [onlyEnabled, setOnlyEnabled] = useState(false)
  const [modelPicker, setModelPicker] = useState<ModelPickerState | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const data = await fetchWarmupConfig()
      const nextProviders = data.providers || []
      setProviders(nextProviders)
      setDraft(normalizeWarmupConfig(data.config, nextProviders))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const enabledProviderCount = useMemo(() => {
    if (!draft) return 0
    return providers.reduce((count, provider) => (
      draft.providers[provider.id]?.enabled ? count + 1 : count
    ), 0)
  }, [draft, providers])

  const filteredProviders = useMemo(() => {
    const keyword = search.trim().toLowerCase()
    return providers.filter(provider => {
      if (onlyEnabled && !draft?.providers[provider.id]?.enabled) return false
      return matchesProviderSearch(provider, keyword)
    })
  }, [draft, onlyEnabled, providers, search])

  const patchDraft = (next: Partial<WarmupConfig>) => {
    setError('')
    setDraft(prev => prev ? { ...prev, ...next } : prev)
  }

  const updateProvider = (providerId: string, patch: Partial<ProviderWarmupRule>) => {
    setError('')
    setDraft(prev => {
      if (!prev) return prev
      const current = prev.providers[providerId] || { enabled: false, accountScope: 'all_enabled', accountIds: [], targets: {} }
      return {
        ...prev,
        providers: { ...prev.providers, [providerId]: { ...current, ...patch } },
      }
    })
  }

  const toggleWeekday = (day: number) => {
    if (!draft) return
    const exists = draft.weeklyDays.includes(day)
    patchDraft({ weeklyDays: exists ? draft.weeklyDays.filter(d => d !== day) : [...draft.weeklyDays, day] })
  }

  const save = async () => {
    if (!draft || saving) return
    const checked = validateWarmupConfig(draft)
    if (!checked.valid) {
      setError(validationMessage(checked.errors[0]))
      return
    }
    setSaving(true)
    setError('')
    try {
      await saveWarmupConfig(buildWarmupSaveBody(draft).config)
      onSaved()
      onClose()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setSaving(false)
    }
  }

  const windowTargetHint =
    draft?.windowTarget === 'weekly'
      ? t('只在每周额度为 100% 且未开始倒计时时预热，一周仅需触发一次。')
      : draft?.windowTarget === '5h'
        ? t('针对 5 小时滚动窗口预热，提前开启当前 5 小时重置倒计时。')
        : t('每周或 5 小时任一窗口处于 100% 未计时状态时即触发预热。')

  return (
    <BottomSheet
      open
      title={t('账号预热配置')}
      onClose={() => { if (!saving) onClose() }}
      footer={
        <div style={{ display: 'flex', gap: 10, width: '100%' }}>
          <button type='button' className='fc-btn' style={{ flex: 1 }} disabled={saving} onClick={onClose}>
            {t('取消')}
          </button>
          <button
            type='button'
            className='fc-btn is-primary'
            style={{ flex: 1 }}
            disabled={loading || saving || !draft}
            onClick={() => void save()}
          >
            {saving ? t('保存中…') : t('保存配置')}
          </button>
        </div>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ fontSize: 12.5, color: 'var(--fc-text-muted)' }}>
          {t('按周期或满额状态发送极简对话，提前启动每周或 5 小时额度倒计时。')}
        </div>
        {error ? (
          <CommonCard>
            <div style={{ fontSize: 12.5, color: 'var(--fc-danger)' }}>{error}</div>
          </CommonCard>
        ) : null}
        {loading ? (
          <EmptyBlock icon='clock' title={t('正在加载预热配置…')} />
        ) : draft ? (
          <>
            <CommonCard>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 13.5, fontWeight: 700 }}>{t('开启自动预热')}</div>
                  <div style={{ fontSize: 11.5, color: 'var(--fc-text-muted)', marginTop: 2 }}>
                    {draft.enabled ? t('开启后按下方计划自动预热') : t('关闭后不影响在账号页手动预热')}
                  </div>
                </div>
                <CommonSwitch checked={draft.enabled} disabled={saving} onChange={enabled => patchDraft({ enabled })} />
              </div>
            </CommonCard>

            <CommonCard>
              <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 8 }}>{t('预热目标窗口')}</div>
              <SegmentedControl<WarmupWindowTarget>
                value={draft.windowTarget}
                onChange={windowTarget => patchDraft({ windowTarget })}
                options={[
                  { id: 'weekly', label: t('每周窗口') },
                  { id: '5h', label: t('5 小时窗口') },
                  { id: 'either', label: t('每周或 5 小时') },
                ]}
              />
              <div style={{ fontSize: 11.5, color: 'var(--fc-text-muted)', marginTop: 8 }}>{windowTargetHint}</div>
            </CommonCard>

            <CommonCard>
              <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 8 }}>{t('执行频率')}</div>
              <SegmentedControl<WarmupScheduleMode>
                value={draft.scheduleMode}
                onChange={scheduleMode => patchDraft({ scheduleMode })}
                options={[
                  { id: 'weekly', label: t('按周') },
                  { id: 'daily', label: t('按天') },
                  { id: 'hourly', label: t('按小时') },
                  { id: 'on_reset', label: t('满额自动') },
                ]}
              />

              {draft.scheduleMode === 'weekly' ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 10 }}>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {WEEKDAYS.map(item => {
                      const active = draft.weeklyDays.includes(item.day)
                      return (
                        <button
                          key={item.day}
                          type='button'
                          className={`fc-filter-pill ${active ? 'is-active' : ''}`}
                          onClick={() => toggleWeekday(item.day)}
                        >
                          {weekdayLabel(item.day)}
                        </button>
                      )
                    })}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                    <span style={{ fontSize: 12.5, color: 'var(--fc-text-muted)' }}>{t('执行时间')}</span>
                    <input
                      className='fc-input fc-mono'
                      style={{ width: 116 }}
                      type='time'
                      value={draft.runTime}
                      onChange={e => patchDraft({ runTime: e.target.value || '08:00' })}
                    />
                  </div>
                </div>
              ) : null}

              {draft.scheduleMode === 'daily' ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 10 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5 }}>
                    <span>{t('每隔')}</span>
                    <input
                      className='fc-input fc-mono'
                      style={{ width: 76 }}
                      type='number'
                      min={1}
                      max={30}
                      value={String(draft.everyDays)}
                      onChange={e => patchDraft({ everyDays: Math.max(1, Math.min(30, Number(e.target.value) || 1)) })}
                    />
                    <span>{t('天（1 即每天）')}</span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                    <span style={{ fontSize: 12.5, color: 'var(--fc-text-muted)' }}>{t('执行时间')}</span>
                    <input
                      className='fc-input fc-mono'
                      style={{ width: 116 }}
                      type='time'
                      value={draft.runTime}
                      onChange={e => patchDraft({ runTime: e.target.value || '08:00' })}
                    />
                  </div>
                </div>
              ) : null}

              {draft.scheduleMode === 'hourly' ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 10 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5 }}>
                    <span>{t('每隔')}</span>
                    <input
                      className='fc-input fc-mono'
                      style={{ width: 76 }}
                      type='number'
                      min={1}
                      max={168}
                      value={String(draft.everyHours)}
                      onChange={e => patchDraft({ everyHours: Math.max(1, Math.min(168, Number(e.target.value) || 5)) })}
                    />
                    <span>{t('小时执行一次')}</span>
                  </div>
                  <div style={{ display: 'flex', gap: 6 }}>
                    {HOUR_PRESETS.map(hours => (
                      <button
                        key={hours}
                        type='button'
                        className={`fc-btn is-sm ${draft.everyHours === hours ? 'is-primary' : ''}`}
                        onClick={() => patchDraft({ everyHours: hours })}
                      >
                        {`${hours}h`}
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}

              {draft.scheduleMode === 'on_reset' ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 10 }}>
                  <div style={{ fontSize: 12.5 }}>{t('检测到目标窗口恢复 100% 未计时自动预热')}</div>
                  <div style={{ fontSize: 11.5, color: 'var(--fc-text-muted)' }}>
                    {t('同一账号同一配额组触发后进入冷却，防止重复发送')}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5 }}>
                    <span>{t('冷却')}</span>
                    <input
                      className='fc-input fc-mono'
                      style={{ width: 76 }}
                      type='number'
                      min={1}
                      max={168}
                      value={String(draft.cooldownHours)}
                      onChange={e => patchDraft({ cooldownHours: Math.max(1, Math.min(168, Number(e.target.value) || 4)) })}
                    />
                    <span>{t('小时')}</span>
                  </div>
                </div>
              ) : null}
            </CommonCard>

            <CommonCard>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span style={{ fontSize: 13, fontWeight: 700 }}>{t('预热提示词')}</span>
                  {draft.prompt !== t('你好') ? (
                    <button type='button' className='fc-btn is-sm' onClick={() => patchDraft({ prompt: t('你好') })}>
                      {t('恢复默认')}
                    </button>
                  ) : null}
                </div>
                <input
                  className='fc-input'
                  value={draft.prompt}
                  placeholder={t('你好')}
                  onChange={e => patchDraft({ prompt: e.target.value })}
                />
                {draft.scheduleMode !== 'on_reset' ? (
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 12.5, fontWeight: 600 }}>{t('仅预热满额（100%）未计时的窗口')}</div>
                      <div style={{ fontSize: 11.5, color: 'var(--fc-text-muted)' }}>
                        {t('目标窗口已在倒计时中的自动跳过，不重复消耗额度')}
                      </div>
                    </div>
                    <CommonSwitch
                      checked={draft.onlyFullWindow}
                      onChange={onlyFullWindow => patchDraft({ onlyFullWindow })}
                    />
                  </div>
                ) : null}
              </div>
            </CommonCard>

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <span style={{ fontSize: 13, fontWeight: 700 }}>{t('预热范围与配额组')}</span>
                {providers.length > 0 ? (
                  <TonalChip>{t('已启用 {enabled} / {total}', { enabled: enabledProviderCount, total: providers.length })}</TonalChip>
                ) : null}
              </div>
              {providers.length > 0 && (enabledProviderCount > 0 || onlyEnabled) ? (
                <button
                  type='button'
                  className={`fc-btn is-sm ${onlyEnabled ? 'is-primary' : ''}`}
                  onClick={() => setOnlyEnabled(prev => !prev)}
                >
                  {t('仅看已启用')}
                </button>
              ) : null}
            </div>
            {providers.length > 0 ? (
              <SearchField
                value={search}
                onChange={setSearch}
                placeholder={t('搜索提供商、账号或配额组…')}
              />
            ) : null}

            {providers.length === 0 ? (
              <CommonCard>
                <div style={{ fontSize: 12.5, color: 'var(--fc-text-muted)' }}>
                  {t('当前暂无已添加的账号，请先在「账号」页添加账号后再配置预热范围。')}
                </div>
              </CommonCard>
            ) : filteredProviders.length === 0 ? (
              <EmptyBlock
                icon='search'
                title={t('没有匹配的提供商或配额组')}
                action={
                  <button
                    type='button'
                    className='fc-btn is-sm'
                    onClick={() => { setSearch(''); setOnlyEnabled(false) }}
                  >
                    {onlyEnabled ? t('清除筛选') : t('清空搜索')}
                  </button>
                }
              />
            ) : (
              filteredProviders.map(provider => {
                const rule = draft.providers[provider.id] || defaultWarmupRule(provider)
                const enabledCount = provider.accounts.filter(acc => acc.enabled).length
                return (
                  <CommonCard key={provider.id}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, flexWrap: 'wrap' }}>
                        <span style={{ fontSize: 13.5, fontWeight: 700 }}>{provider.label}</span>
                        <TonalChip>{t('{n} 个启用', { n: enabledCount })}</TonalChip>
                      </div>
                      <CommonSwitch
                        checked={rule.enabled}
                        onChange={enabled => {
                          const nextTargets = Object.keys(rule.targets).length > 0
                            ? rule.targets
                            : defaultWarmupRule(provider).targets
                          updateProvider(provider.id, { enabled, targets: nextTargets })
                        }}
                      />
                    </div>
                    {rule.enabled ? (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 10 }}>
                        <div>
                          <div style={{ fontSize: 11.5, color: 'var(--fc-text-muted)', marginBottom: 6 }}>{t('作用账号')}</div>
                          <SegmentedControl<'all_enabled' | 'selected'>
                            value={rule.accountScope}
                            onChange={accountScope => updateProvider(provider.id, { accountScope })}
                            options={[
                              { id: 'all_enabled', label: t('全部启用账号') },
                              { id: 'selected', label: t('指定账号') },
                            ]}
                          />
                        </div>
                        {rule.accountScope === 'selected' ? (
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                            {provider.accounts.map(acc => {
                              const active = rule.accountIds.includes(acc.id)
                              return (
                                <button
                                  key={acc.id}
                                  type='button'
                                  disabled={!acc.enabled}
                                  className={`fc-filter-pill ${active ? 'is-active' : ''}`}
                                  style={!acc.enabled ? { opacity: 0.5 } : undefined}
                                  onClick={() => {
                                    const nextIds = active
                                      ? rule.accountIds.filter(id => id !== acc.id)
                                      : [...new Set([...rule.accountIds, acc.id])]
                                    updateProvider(provider.id, { accountIds: nextIds })
                                  }}
                                >
                                  {acc.name}
                                </button>
                              )
                            })}
                          </div>
                        ) : null}
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                          {provider.groups.map(group => {
                            const checked = group.id in rule.targets
                            const selectedModel = rule.targets[group.id] || group.defaultModel || ''
                            const modelList = group.models.length
                              ? group.models
                              : (selectedModel ? [selectedModel] : [])
                            return (
                              <div
                                key={group.id}
                                className='fc-inner-block'
                                style={{ padding: '8px 10px', display: 'flex', flexDirection: 'column', gap: 6 }}
                              >
                                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                                  <button
                                    type='button'
                                    disabled={!selectedModel && modelList.length === 0}
                                    className={`fc-filter-pill ${checked ? 'is-active' : ''}`}
                                    onClick={() => {
                                      const nextTargets = { ...rule.targets }
                                      if (checked) delete nextTargets[group.id]
                                      else nextTargets[group.id] = selectedModel || modelList[0] || ''
                                      updateProvider(provider.id, { targets: nextTargets })
                                    }}
                                  >
                                    {group.name}
                                  </button>
                                  {modelList.length > 0 ? (
                                    <div style={{ flex: 1, maxWidth: 220, minWidth: 0 }}>
                                      <PickerTrigger
                                        valueLabel={selectedModel || t('选择模型')}
                                        disabled={!checked}
                                        onClick={() => setModelPicker({
                                          providerId: provider.id,
                                          groupId: group.id,
                                          groupName: group.name,
                                          options: modelList,
                                          value: selectedModel,
                                        })}
                                      />
                                    </div>
                                  ) : (
                                    <span style={{ fontSize: 11, color: 'var(--fc-text-muted)' }}>
                                      {t('暂无可用模型，请先刷新模型目录')}
                                    </span>
                                  )}
                                </div>
                              </div>
                            )
                          })}
                        </div>
                      </div>
                    ) : null}
                  </CommonCard>
                )
              })
            )}
          </>
        ) : null}
      </div>

      <PickerSheet
        open={modelPicker !== null}
        title={modelPicker ? `${modelPicker.groupName} · ${t('选择模型')}` : t('选择模型')}
        value={modelPicker?.value || ''}
        options={(modelPicker?.options || []).map(model => ({ value: model, label: model }))}
        onSelect={model => {
          if (!modelPicker) return
          setDraft(prev => {
            if (!prev) return prev
            const current = prev.providers[modelPicker.providerId] || defaultWarmupRule(
              providers.find(item => item.id === modelPicker.providerId) || {
                id: modelPicker.providerId,
                label: modelPicker.providerId,
                accounts: [],
                groups: [],
              },
            )
            return {
              ...prev,
              providers: {
                ...prev.providers,
                [modelPicker.providerId]: {
                  ...current,
                  targets: { ...current.targets, [modelPicker.groupId]: model },
                },
              },
            }
          })
          setModelPicker(null)
        }}
        onClose={() => setModelPicker(null)}
      />
    </BottomSheet>
  )
}
