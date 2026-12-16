import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  fetchWarmupConfig,
  runManualWarmup,
  type WarmupConfig,
  type WarmupProviderOption,
  type WarmupWindowTarget,
} from '../core/maintenance-api'
import {
  buildManualWarmupPayload,
  manualTargetsForAccounts,
  validateManualWarmupDraft,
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

type ModelPickerState = {
  providerId: string
  groupId: string
  groupName: string
  options: string[]
  value: string
}

export function MaintenanceManualSheet({
  onClose,
  onSaved,
}: {
  onClose: () => void
  onSaved: () => void
}) {
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [providers, setProviders] = useState<WarmupProviderOption[]>([])
  const [savedConfig, setSavedConfig] = useState<WarmupConfig | null>(null)
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [targets, setTargets] = useState<Record<string, Record<string, string>>>({})
  const [prompt, setPrompt] = useState(() => t('你好'))
  const [onlyFullWindow, setOnlyFullWindow] = useState(true)
  const [windowTarget, setWindowTarget] = useState<WarmupWindowTarget>('either')
  const [search, setSearch] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [modelPicker, setModelPicker] = useState<ModelPickerState | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const data = await fetchWarmupConfig()
      setProviders(data.providers || [])
      setSavedConfig(data.config)
      setPrompt(data.config.prompt || t('你好'))
      setWindowTarget(data.config.windowTarget || 'either')
      setOnlyFullWindow(data.config.onlyFullWindow !== false)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const draftPayload = useMemo(() => buildManualWarmupPayload({
    accountIds: selectedIds,
    targets,
    prompt,
    onlyFullWindow,
    windowTarget,
  }), [selectedIds, targets, prompt, onlyFullWindow, windowTarget])

  const validation = useMemo(() => validateManualWarmupDraft({
    accountIds: selectedIds,
    targets,
    prompt,
    onlyFullWindow,
    windowTarget,
  }), [selectedIds, targets, prompt, onlyFullWindow, windowTarget])

  const picked = useMemo(
    () => manualTargetsForAccounts(providers, selectedIds, savedConfig?.providers || {}),
    [providers, selectedIds, savedConfig],
  )

  const keyword = search.trim().toLowerCase()
  const filteredProviders = useMemo(() => {
    if (!keyword) return providers
    return providers.filter(provider =>
      provider.label.toLowerCase().includes(keyword)
      || provider.id.toLowerCase().includes(keyword)
      || provider.accounts.some(acc => acc.name.toLowerCase().includes(keyword)),
    )
  }, [providers, keyword])

  const toggleAccount = (accountId: string) => {
    const nextIds = selectedIds.includes(accountId)
      ? selectedIds.filter(id => id !== accountId)
      : [...selectedIds, accountId]
    setSelectedIds(nextIds)
    const auto = manualTargetsForAccounts(providers, nextIds, savedConfig?.providers || {})
    const merged: Record<string, Record<string, string>> = {}
    for (const [providerId, groups] of Object.entries(auto.targets)) {
      merged[providerId] = {}
      for (const [groupId, model] of Object.entries(groups)) {
        merged[providerId][groupId] = targets[providerId]?.[groupId] || model
      }
    }
    setTargets(merged)
    setError('')
  }

  const toggleGroup = (provider: WarmupProviderOption, groupId: string) => {
    const group = provider.groups.find(item => item.id === groupId)
    const current = targets[provider.id] || {}
    const next = { ...current }
    if (groupId in next) delete next[groupId]
    else next[groupId] = group?.defaultModel || group?.models[0] || ''
    setTargets(prev => ({ ...prev, [provider.id]: next }))
  }

  const submit = async () => {
    if (submitting) return
    if (!validation.valid) {
      setError(validation.errors.includes('accounts')
        ? t('请至少选择一个要预热的账号')
        : t('预热提示词不能超过 200 个字符'))
      return
    }
    setSubmitting(true)
    setError('')
    try {
      await runManualWarmup(draftPayload)
      onSaved()
      onClose()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <BottomSheet
      open
      title={t('手动预热')}
      onClose={() => { if (!submitting) onClose() }}
      footer={
        <div style={{ display: 'flex', gap: 10, width: '100%' }}>
          <button type='button' className='fc-btn' style={{ flex: 1 }} disabled={submitting} onClick={onClose}>
            {t('取消')}
          </button>
          <button
            type='button'
            className='fc-btn is-primary'
            style={{ flex: 1 }}
            disabled={loading || submitting || !validation.valid}
            onClick={() => void submit()}
          >
            {submitting ? t('执行中…') : t('开始预热')}
          </button>
        </div>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ fontSize: 12.5, color: 'var(--fc-text-muted)' }}>
          {t('选择账号后立即发送预热对话；会真实消耗模型额度，并生成一条手动维护记录。')}
        </div>
        {error ? (
          <CommonCard>
            <div style={{ fontSize: 12.5, color: 'var(--fc-danger)' }}>{error}</div>
          </CommonCard>
        ) : null}
        {loading ? (
          <EmptyBlock icon='clock' title={t('正在加载预热配置…')} />
        ) : providers.length === 0 ? (
          <CommonCard>
            <div style={{ fontSize: 12.5, color: 'var(--fc-text-muted)' }}>
              {t('当前暂无已添加的账号，请先在「账号」页添加账号后再配置预热范围。')}
            </div>
          </CommonCard>
        ) : (
          <>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <span style={{ fontSize: 13, fontWeight: 700 }}>{t('选择账号')}</span>
              <TonalChip tone={selectedIds.length ? 'primary' : 'neutral'}>
                {t('已选 {n} 个账号', { n: selectedIds.length })}
              </TonalChip>
            </div>
            <SearchField value={search} onChange={setSearch} placeholder={t('搜索提供商或账号…')} />
            {filteredProviders.map(provider => (
              <CommonCard key={provider.id}>
                <div style={{ fontSize: 13.5, fontWeight: 700, marginBottom: 8 }}>{provider.label}</div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {provider.accounts.map(acc => {
                    const active = selectedIds.includes(acc.id)
                    return (
                      <div key={acc.id} style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <button
                          type='button'
                          disabled={!acc.enabled}
                          className={`fc-filter-pill ${active ? 'is-active' : ''}`}
                          style={!acc.enabled ? { opacity: 0.5 } : undefined}
                          onClick={() => toggleAccount(acc.id)}
                        >
                          {acc.name}
                        </button>
                        {acc.hasUnstartedWeekly ? <TonalChip tone='success'>{t('每周满额')}</TonalChip> : null}
                        {acc.hasUnstarted5h ? <TonalChip tone='primary'>{t('5 小时满额')}</TonalChip> : null}
                      </div>
                    )
                  })}
                </div>
              </CommonCard>
            ))}

            {picked.providers.length > 0 ? (
              <>
                <div style={{ fontSize: 13, fontWeight: 700 }}>{t('预热配额组与模型')}</div>
                {picked.providers.map(provider => (
                  <CommonCard key={`target:${provider.id}`}>
                    <div style={{ fontSize: 13.5, fontWeight: 700, marginBottom: 8 }}>{provider.label}</div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      {provider.groups.map(group => {
                        const providerTargets = targets[provider.id] || {}
                        const checked = group.id in providerTargets
                        const modelList = group.models.length
                          ? group.models
                          : (group.defaultModel ? [group.defaultModel] : [])
                        const selectedModel = providerTargets[group.id] || group.defaultModel || ''
                        return (
                          <div
                            key={group.id}
                            className='fc-inner-block'
                            style={{ padding: '8px 10px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}
                          >
                            <button
                              type='button'
                              className={`fc-filter-pill ${checked ? 'is-active' : ''}`}
                              onClick={() => toggleGroup(provider, group.id)}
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
                        )
                      })}
                    </div>
                  </CommonCard>
                ))}
              </>
            ) : null}

            <CommonCard>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div>
                  <div style={{ fontSize: 12.5, fontWeight: 600, marginBottom: 4 }}>{t('预热提示词')}</div>
                  <input className='fc-input' value={prompt} placeholder={t('你好')} onChange={e => setPrompt(e.target.value)} />
                </div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 12.5, fontWeight: 600 }}>{t('仅预热满额（100%）未计时的窗口')}</div>
                    <div style={{ fontSize: 11.5, color: 'var(--fc-text-muted)' }}>
                      {t('目标窗口已在倒计时中的自动跳过，不重复消耗额度')}
                    </div>
                  </div>
                  <CommonSwitch checked={onlyFullWindow} onChange={setOnlyFullWindow} />
                </div>
                <div>
                  <div style={{ fontSize: 12.5, fontWeight: 600, marginBottom: 6 }}>{t('判定依据')}</div>
                  <SegmentedControl<WarmupWindowTarget>
                    value={windowTarget}
                    onChange={setWindowTarget}
                    options={[
                      { id: 'weekly', label: t('每周窗口') },
                      { id: '5h', label: t('5 小时窗口') },
                      { id: 'either', label: t('每周或 5 小时') },
                    ]}
                  />
                </div>
              </div>
            </CommonCard>
          </>
        )}
      </div>

      <PickerSheet
        open={modelPicker !== null}
        title={modelPicker ? `${modelPicker.groupName} · ${t('选择模型')}` : t('选择模型')}
        value={modelPicker?.value || ''}
        options={(modelPicker?.options || []).map(model => ({ value: model, label: model }))}
        onSelect={model => {
          if (modelPicker) {
            setTargets(prev => ({
              ...prev,
              [modelPicker.providerId]: {
                ...(prev[modelPicker.providerId] || {}),
                [modelPicker.groupId]: model,
              },
            }))
          }
          setModelPicker(null)
        }}
        onClose={() => setModelPicker(null)}
      />
    </BottomSheet>
  )
}
