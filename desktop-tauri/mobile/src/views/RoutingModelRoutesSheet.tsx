import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  fetchRoutingWorkspace,
  saveRoutingProfile,
  type Account,
  type RouteProfile,
  type RouteWorkspace,
  type RouteWorkspaceSorting,
} from '../core/api'
import { providerDisplayName } from '../core/format'
import { t } from '../core/i18n'
import {
  accountDisplayName,
  accountProvider,
  buildIndependentProfile,
  buildProfileDeletePayload,
  buildProfileSavePayload,
  cloneProfile,
  completeProviderAccountOrder,
  moveProfileAccount,
  moveProfileProvider,
  orderedProfileProviders,
  profileAccountIncluded,
  profileDirty,
  profileParticipants,
  profileProviderIncluded,
  profileProviderOrderMode,
  profileProviderScope,
  setProfileAccountOrderMode,
  setProfileProviderIncluded,
  setProfileRule,
  setProfileScope,
  sortRoutingModels,
  toggleProfileAccount,
} from '../core/routing-groups'
import { store } from '../core/store'
import {
  BottomSheet,
  CommonCard,
  CommonSwitch,
  EmptyBlock,
  SearchField,
  SectionHeader,
  TonalChip,
} from '../ui/components'
import { PickerSheet, PickerTrigger, type PickerOption } from '../ui/pickers'
import { GlyphIcon } from '../ui/icons'

const STRATEGY_OPTIONS: ReadonlyArray<PickerOption> = [
  { value: 'order', label: '顺序优先' },
  { value: 'rotate', label: '负载均衡' },
  { value: 'provider', label: '成员内轮询' },
]

const STICKY_OPTIONS: ReadonlyArray<PickerOption> = [
  { value: 'auto', label: '自动' },
  { value: 'session', label: '会话内' },
  { value: 'turn', label: '每轮' },
  { value: 'off', label: '已停用' },
]

const PRIORITY_OPTIONS: ReadonlyArray<PickerOption> = [
  { value: 'sticky', label: '会话粘滞 > 消耗顺序' },
  { value: 'consumption', label: '消耗顺序 > 会话粘滞' },
]

const SCOPE_OPTIONS: ReadonlyArray<PickerOption> = [
  { value: 'all', label: '全部自动参与' },
  { value: 'selected', label: '仅加入的参与' },
]

const ACCOUNT_ORDER_OPTIONS: ReadonlyArray<PickerOption> = [
  { value: 'followGroup', label: '跟随提供商组' },
  { value: 'manual', label: '本路由手动' },
]

function optionLabel(options: ReadonlyArray<PickerOption>, value: string): string {
  return options.find(option => option.value === value)?.label || value
}

function SmallButton({
  children,
  onClick,
  disabled,
  primary,
  danger,
}: {
  children: React.ReactNode
  onClick: () => void
  disabled?: boolean
  primary?: boolean
  danger?: boolean
}) {
  return (
    <button
      type='button'
      className={`fc-btn is-sm ${primary ? 'is-primary' : danger ? 'is-danger' : 'is-tonal'}`}
      style={{ height: 30, padding: '0 10px', fontSize: 12 }}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </button>
  )
}

function ProviderAccountsSheet({
  open,
  providerId,
  providerLabel,
  profile,
  accounts,
  sorting,
  onChange,
  onClose,
}: {
  open: boolean
  providerId: string
  providerLabel: string
  profile: RouteProfile
  accounts: Account[]
  sorting?: RouteWorkspaceSorting | null
  onChange: (next: RouteProfile) => void
  onClose: () => void
}) {
  const [modePicker, setModePicker] = useState(false)
  useEffect(() => {
    if (!open) setModePicker(false)
  }, [open])
  if (!providerId) return null
  const list = accounts.filter(account => accountProvider(account) === providerId)
  const byId = new Map(list.map(account => [account.id, account]))
  const mode = profileProviderOrderMode(profile, providerId)
  const fullOrder = completeProviderAccountOrder(profile, providerId, accounts, sorting)
  const order = fullOrder.filter(id => byId.has(id))
  const joined = order.filter(id => profileAccountIncluded(profile, id))
  const excluded = order.filter(id => !profileAccountIncluded(profile, id))
  const total = list.length
  const renderRow = (id: string, included: boolean, index: number, bucketLength: number) => {
    const account = byId.get(id)
    return (
      <div key={id} className='fc-inner-block' style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ fontSize: 13, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {included ? `#${index + 1} ` : ''}{account ? accountDisplayName(account) : id}
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)' }}>
              {account?.enabled === false ? t('账号已禁用') : included ? t('参与本路由') : t('未参与本路由')}
            </div>
          </div>
          <CommonSwitch
            checked={included}
            onChange={() => onChange(toggleProfileAccount(profile, providerId, id, accounts, sorting))}
          />
        </div>
        {included ? (
          <div style={{ display: 'flex', gap: 6 }}>
            <SmallButton
              disabled={mode === 'followGroup' || index === 0}
              onClick={() => onChange(moveProfileAccount(profile, providerId, id, -1, accounts, sorting))}
            >
              {t('上移')}
            </SmallButton>
            <SmallButton
              disabled={mode === 'followGroup' || index === bucketLength - 1}
              onClick={() => onChange(moveProfileAccount(profile, providerId, id, 1, accounts, sorting))}
            >
              {t('下移')}
            </SmallButton>
          </div>
        ) : null}
      </div>
    )
  }
  return (
    <>
      <BottomSheet
        open={open}
        title={t('账号与消耗顺序')}
        onClose={onClose}
        fixedHeader={
          <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>
            {providerLabel} · {t('{selected} / {total} 个账号参与', { selected: joined.length, total })}
          </div>
        }
        footer={
          <button type='button' className='fc-btn is-primary' style={{ width: '100%' }} onClick={onClose}>
            {t('完成')}
          </button>
        }
      >
        <CommonCard>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div style={{ flex: 1, fontSize: 12.5, fontWeight: 600 }}>{t('消耗顺序')}</div>
            <div style={{ width: 170 }}>
              <PickerTrigger
                valueLabel={t(optionLabel(ACCOUNT_ORDER_OPTIONS, mode))}
                onClick={() => setModePicker(true)}
                ariaLabel={t('消耗顺序')}
              />
            </div>
          </div>
          <div style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)', marginTop: 6 }}>
            {mode === 'followGroup'
              ? t('当前跟随提供商组顺序，切为「本路由手动」后可单独调整')
              : t('本路由手动顺序只影响这个模型路由，不改写全局账号顺序')}
          </div>
        </CommonCard>

        <SectionHeader title={t('已参与账号（{n}）', { n: joined.length })} />
        {joined.length ? (
          joined.map((id, index) => renderRow(id, true, index, joined.length))
        ) : (
          <div className='fc-inner-block' style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)' }}>
            {t('该提供商还没有参与账号')}
          </div>
        )}

        {excluded.length ? (
          <>
            <SectionHeader title={t('未参与账号（{n}）', { n: excluded.length })} />
            {excluded.map((id, index) => renderRow(id, false, index, excluded.length))}
          </>
        ) : null}

        {!list.length ? (
          <div className='fc-inner-block' style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)' }}>
            {t('该提供商没有账号，请先到账号页添加。')}
          </div>
        ) : null}
      </BottomSheet>
      <PickerSheet
        open={modePicker}
        title={t('选择消耗顺序')}
        options={[...ACCOUNT_ORDER_OPTIONS].map(option => ({ ...option, label: t(option.label) }))}
        value={mode}
        onSelect={next => {
          onChange(setProfileAccountOrderMode(profile, providerId, next === 'manual' ? 'manual' : 'followGroup', accounts, sorting))
          setModePicker(false)
        }}
        onClose={() => setModePicker(false)}
      />
    </>
  )
}

export function RoutingModelRoutesSheet({
  open,
  onClose,
  onSaved,
}: {
  open: boolean
  onClose: () => void
  onSaved?: () => void
}) {
  const [base, setBase] = useState<RouteWorkspace | null>(null)
  const [query, setQuery] = useState('')
  const [selectedModel, setSelectedModel] = useState('')
  const [workspace, setWorkspace] = useState<RouteWorkspace | null>(null)
  const [draft, setDraft] = useState<RouteProfile | null>(null)
  const [baseline, setBaseline] = useState<RouteProfile | null>(null)
  const [mode, setMode] = useState<'inherit' | 'custom'>('inherit')
  const [loadingBase, setLoadingBase] = useState(false)
  const [loadingModel, setLoadingModel] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [picker, setPicker] = useState<'strategy' | 'sticky' | 'priority' | 'scope' | null>(null)
  const [accountProviderId, setAccountProviderId] = useState<string | null>(null)
  const [confirmRemove, setConfirmRemove] = useState(false)

  const loadBase = useCallback(async (signal?: AbortSignal) => {
    setLoadingBase(true)
    setError('')
    try {
      const res = await fetchRoutingWorkspace(undefined, signal)
      setBase(res)
    } catch (err) {
      if (!signal?.aborted) setError(err instanceof Error ? err.message : t('读取路由工作区失败'))
    } finally {
      if (!signal?.aborted) setLoadingBase(false)
    }
  }, [])

  useEffect(() => {
    if (!open) return
    const ac = new AbortController()
    setQuery('')
    setSelectedModel('')
    setWorkspace(null)
    setDraft(null)
    setBaseline(null)
    setMode('inherit')
    setError('')
    setConfirmRemove(false)
    setAccountProviderId(null)
    void loadBase(ac.signal)
    return () => ac.abort()
  }, [open, loadBase])

  const adopt = (ws: RouteWorkspace, nextMode: 'inherit' | 'custom') => {
    setWorkspace(ws)
    setDraft(cloneProfile(ws.profile))
    setBaseline(nextMode === 'custom' ? cloneProfile(ws.profile) : null)
    setMode(nextMode)
    setSelectedModel(ws.model || selectedModel)
    setConfirmRemove(false)
    setError('')
  }

  const openModel = async (model: string) => {
    if (loadingModel || saving) return
    setSelectedModel(model)
    setLoadingModel(true)
    setError('')
    setConfirmRemove(false)
    try {
      const ws = await fetchRoutingWorkspace(model)
      adopt(ws, ws.customized ? 'custom' : 'inherit')
    } catch (err) {
      setError(err instanceof Error ? err.message : t('读取路由工作区失败'))
    } finally {
      setLoadingModel(false)
    }
  }

  const reloadModel = async () => {
    if (!selectedModel || loadingModel || saving) return
    setLoadingModel(true)
    setError('')
    try {
      const ws = await fetchRoutingWorkspace(selectedModel)
      adopt(ws, ws.customized ? 'custom' : 'inherit')
      store.toast(t('已重新读取'), 'success')
    } catch (err) {
      setError(err instanceof Error ? err.message : t('读取路由工作区失败'))
    } finally {
      setLoadingModel(false)
    }
  }

  const mutateProfile = (next: RouteProfile) => {
    setDraft(next)
    setConfirmRemove(false)
  }

  const createIndependent = async () => {
    if (!workspace || !workspace.revision || !selectedModel || saving) return
    setSaving(true)
    setError('')
    try {
      const profile = buildIndependentProfile(workspace)
      const saved = await saveRoutingProfile(buildProfileSavePayload(selectedModel, profile, workspace.revision))
      if (!saved.revision) throw new Error(t('保存响应不完整，请刷新当前配置确认结果'))
      adopt(saved, 'custom')
      store.toast(t('路由配置已保存，仅影响后续选路'), 'success')
      onSaved?.()
      void loadBase()
    } catch (err) {
      const message = err instanceof Error ? err.message : t('保存失败')
      setError(message)
      store.toast(message, 'danger')
    } finally {
      setSaving(false)
    }
  }

  const saveProfile = async () => {
    if (!workspace || !draft || !workspace.revision || !selectedModel || saving) return
    if (!profileDirty(draft, baseline)) return
    setSaving(true)
    setError('')
    try {
      const saved = await saveRoutingProfile(buildProfileSavePayload(selectedModel, draft, workspace.revision))
      if (!saved.revision) throw new Error(t('保存响应不完整，请刷新当前配置确认结果'))
      adopt(saved, saved.customized ? 'custom' : 'inherit')
      store.toast(t('路由配置已保存，仅影响后续选路'), 'success')
      onSaved?.()
      void loadBase()
    } catch (err) {
      const message = err instanceof Error ? err.message : t('保存失败')
      setError(message)
      store.toast(message, 'danger')
    } finally {
      setSaving(false)
    }
  }

  const removeIndependent = async () => {
    if (!workspace || !workspace.revision || !selectedModel || saving) return
    setSaving(true)
    setError('')
    try {
      const saved = await saveRoutingProfile(buildProfileDeletePayload(selectedModel, workspace.revision))
      if (!saved.revision) throw new Error(t('保存响应不完整，请刷新当前配置确认结果'))
      adopt(saved, 'inherit')
      store.toast(t('已删除独立配置，改为跟随全局'), 'success')
      onSaved?.()
      void loadBase()
    } catch (err) {
      const message = err instanceof Error ? err.message : t('删除失败')
      setError(message)
      store.toast(message, 'danger')
    } finally {
      setSaving(false)
    }
  }

  const models = useMemo(() => {
    const sorted = sortRoutingModels(base?.models || [], base?.modelLastUsed)
    const q = query.trim().toLowerCase()
    return q ? sorted.filter(model => model.toLowerCase().includes(q)) : sorted
  }, [base, query])
  const configuredSet = useMemo(
    () => new Set((base?.configuredModels || []).map(model => model.trim().toLowerCase())),
    [base],
  )

  const accounts = workspace?.accounts || []
  const providerMeta = useMemo(() => {
    const map = new Map<string, { label: string; accountCount: number }>()
    for (const item of workspace?.providers || []) map.set(item.id, { label: item.label || item.id, accountCount: item.accountCount })
    return map
  }, [workspace])
  const providerLabel = useCallback((id: string) => providerMeta.get(id)?.label || providerDisplayName(id), [providerMeta])
  const providerIds = useMemo(() => {
    if (!draft) return []
    return orderedProfileProviders(draft, (workspace?.providers || []).map(item => item.id))
  }, [draft, workspace])
  const includedProviders = draft ? providerIds.filter(id => profileProviderIncluded(draft, id)) : []
  const participants = draft ? profileParticipants(draft, accounts) : []

  const globalStrategy = String(workspace?.globalSettings?.routingStrategy || workspace?.settings?.routingStrategy || 'order')
  const globalSticky = String(workspace?.globalSettings?.routingSticky || workspace?.settings?.routingSticky || 'auto')
  const globalPriority = String(workspace?.globalSettings?.routingPriority || workspace?.settings?.routingPriority || 'sticky')

  const pickerValue = picker === 'strategy'
    ? draft?.strategy || '__inherit'
    : picker === 'sticky'
      ? draft?.sticky || '__inherit'
      : picker === 'priority'
        ? draft?.priority || '__inherit'
        : draft ? profileProviderScope(draft) : 'all'

  const pickerOptions: ReadonlyArray<PickerOption> = picker === 'strategy'
    ? [
        { value: '__inherit', label: t('继承全局（{value}）', { value: optionLabel(STRATEGY_OPTIONS, globalStrategy) }) },
        ...STRATEGY_OPTIONS,
      ]
    : picker === 'sticky'
      ? [
          { value: '__inherit', label: t('继承全局（{value}）', { value: optionLabel(STICKY_OPTIONS, globalSticky) }) },
          ...STICKY_OPTIONS,
        ]
      : picker === 'priority'
        ? [
            { value: '__inherit', label: t('继承全局（{value}）', { value: optionLabel(PRIORITY_OPTIONS, globalPriority) }) },
            ...PRIORITY_OPTIONS,
          ]
        : SCOPE_OPTIONS

  const accountSheetProfile = draft
  const accountSheetLabel = accountProviderId ? providerLabel(accountProviderId) : ''

  return (
    <>
      <BottomSheet
        open={open}
        title={selectedModel ? t('模型独立路由') : t('模型独立路由')}
        onClose={onClose}
        actions={
          selectedModel ? (
            <button
              type='button'
              className='fc-btn is-sm is-pill'
              disabled={loadingModel || saving}
              onClick={() => void reloadModel()}
            >
              {t('重新读取')}
            </button>
          ) : null
        }
        footer={
          !selectedModel ? (
            <button type='button' className='fc-btn' style={{ width: '100%' }} onClick={onClose}>
              {t('关闭')}
            </button>
          ) : (
            <div style={{ display: 'flex', gap: 10, width: '100%' }}>
              <button
                type='button'
                className='fc-btn'
                style={{ flex: 1 }}
                onClick={() => {
                  setSelectedModel('')
                  setWorkspace(null)
                  setDraft(null)
                  setBaseline(null)
                  setError('')
                }}
              >
                {t('更换模型')}
              </button>
              {mode === 'custom' ? (
                <button
                  type='button'
                  className='fc-btn is-primary'
                  style={{ flex: 1.4 }}
                  disabled={saving || loadingModel || !draft || !profileDirty(draft, baseline)}
                  onClick={() => void saveProfile()}
                >
                  {saving ? t('保存中…') : t('保存路由配置')}
                </button>
              ) : (
                <button
                  type='button'
                  className='fc-btn is-primary'
                  style={{ flex: 1.4 }}
                  disabled={saving || loadingModel || !workspace}
                  onClick={() => void createIndependent()}
                >
                  {saving ? t('保存中…') : t('创建独立配置')}
                </button>
              )}
            </div>
          )
        }
      >
        {!selectedModel ? (
          <>
            <SearchField value={query} onChange={setQuery} placeholder={t('搜索模型')} />
            {loadingBase && !base ? (
              <EmptyBlock icon='cube' title={t('正在加载模型列表…')} />
            ) : error && !base ? (
              <EmptyBlock icon='alert' title={t('读取路由工作区失败')} description={error} />
            ) : !models.length ? (
              <EmptyBlock icon='cube' title={query ? t('没有匹配的模型') : t('暂无可用模型')} />
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)' }}>
                  {t('选择模型以查看或配置独立路由；未配置的模型沿用全局路由。')}
                </div>
                {models.map(model => {
                  const independent = configuredSet.has(model.trim().toLowerCase())
                  return (
                    <div
                      key={model}
                      className='fc-inner-block'
                      role='button'
                      tabIndex={0}
                      onClick={() => void openModel(model)}
                      style={{ cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 10 }}
                    >
                      <div className='fc-mono' style={{ flex: 1, minWidth: 0, fontSize: 13.5, fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {model}
                      </div>
                      <TonalChip tone={independent ? 'primary' : 'neutral'}>
                        {independent ? t('独立配置') : t('继承全局')}
                      </TonalChip>
                      <GlyphIcon name='chevron-right' size={15} />
                    </div>
                  )
                })}
              </div>
            )}
          </>
        ) : loadingModel && !workspace ? (
          <EmptyBlock icon='route' title={t('正在加载路由工作区…')} />
        ) : !workspace || !draft ? (
          <EmptyBlock icon='alert' title={t('读取路由工作区失败')} description={error} />
        ) : (
          <>
            {error ? (
              <div className='fc-inner-block' style={{ color: 'var(--fc-danger)', fontSize: 12.5, fontWeight: 600 }} role='alert'>
                {error}
              </div>
            ) : null}

            <CommonCard>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                <div className='fc-mono' style={{ flex: 1, minWidth: 0, fontSize: 14, fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {selectedModel}
                </div>
                <TonalChip tone={mode === 'custom' ? 'primary' : 'neutral'}>
                  {mode === 'custom' ? t('独立配置') : t('继承全局')}
                </TonalChip>
              </div>
              <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', lineHeight: 1.55 }}>
                {mode === 'custom'
                  ? t('仅影响此路由的后续请求。保存后对新请求生效。')
                  : t('没有独立配置的模型沿用全局路由。')}
              </div>
              {mode === 'inherit' ? (
                <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', marginTop: 8, lineHeight: 1.7 }}>
                  <div>{t('路由策略')}：{t(optionLabel(STRATEGY_OPTIONS, globalStrategy))}</div>
                  <div>{t('会话粘滞')}：{t(optionLabel(STICKY_OPTIONS, globalSticky))}</div>
                  <div>{t('生效优先级')}：{t(optionLabel(PRIORITY_OPTIONS, globalPriority))}</div>
                </div>
              ) : (
                <>
                  {mode === 'custom' && workspace.customized ? (
                    confirmRemove ? (
                      <div className='fc-inner-block' style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 8 }}>
                        <div style={{ fontSize: 12, color: 'var(--fc-danger)', fontWeight: 600 }}>
                          {t('删除后这个模型会重新跟随全局配置，已保存的独立设置和当前未保存修改都会被移除。')}
                        </div>
                        <div style={{ display: 'flex', gap: 8 }}>
                          <SmallButton onClick={() => setConfirmRemove(false)}>{t('取消')}</SmallButton>
                          <SmallButton danger onClick={() => void removeIndependent()}>{t('确认删除独立配置')}</SmallButton>
                        </div>
                      </div>
                    ) : (
                      <div style={{ marginTop: 8 }}>
                        <SmallButton danger onClick={() => setConfirmRemove(true)}>{t('删除独立配置')}</SmallButton>
                      </div>
                    )
                  ) : null}
                </>
              )}
            </CommonCard>

            {mode === 'custom' ? (
              <>
                <CommonCard>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                    <div>
                      <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)', fontWeight: 600, marginBottom: 6 }}>
                        {t('路由策略')}
                      </div>
                      <PickerTrigger
                        valueLabel={draft.strategy ? t(optionLabel(STRATEGY_OPTIONS, draft.strategy)) : t('继承全局（{value}）', { value: t(optionLabel(STRATEGY_OPTIONS, globalStrategy)) })}
                        disabled={saving}
                        onClick={() => setPicker('strategy')}
                        ariaLabel={t('路由策略')}
                      />
                    </div>
                    <div>
                      <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)', fontWeight: 600, marginBottom: 6 }}>
                        {t('会话粘滞')}
                      </div>
                      <PickerTrigger
                        valueLabel={draft.sticky ? t(optionLabel(STICKY_OPTIONS, draft.sticky)) : t('继承全局（{value}）', { value: t(optionLabel(STICKY_OPTIONS, globalSticky)) })}
                        disabled={saving}
                        onClick={() => setPicker('sticky')}
                        ariaLabel={t('会话粘滞')}
                      />
                    </div>
                    <div>
                      <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)', fontWeight: 600, marginBottom: 6 }}>
                        {t('生效优先级')}
                      </div>
                      <PickerTrigger
                        valueLabel={draft.priority ? t(optionLabel(PRIORITY_OPTIONS, draft.priority)) : t('继承全局（{value}）', { value: t(optionLabel(PRIORITY_OPTIONS, globalPriority)) })}
                        disabled={saving}
                        onClick={() => setPicker('priority')}
                        ariaLabel={t('生效优先级')}
                      />
                    </div>
                    <div>
                      <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)', fontWeight: 600, marginBottom: 6 }}>
                        {t('参与方式')}
                      </div>
                      <PickerTrigger
                        valueLabel={t(optionLabel(SCOPE_OPTIONS, profileProviderScope(draft)))}
                        disabled={saving}
                        onClick={() => setPicker('scope')}
                        ariaLabel={t('参与方式')}
                      />
                      <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', marginTop: 4 }}>
                        {profileProviderScope(draft) === 'all'
                          ? t('新增提供商自动参与；移出本路由的不会自动加回。')
                          : t('只有加入的提供商参与，新增提供商需要手动加入。')}
                      </div>
                    </div>
                  </div>
                </CommonCard>

                <SectionHeader title={t('提供商与账号顺序（{n} 项参与）', { n: includedProviders.length })} />
                {!participants.length ? (
                  <div className='fc-inner-block' style={{ color: 'var(--fc-warning)', fontSize: 12.5, fontWeight: 600 }}>
                    {t('此入口没有参与路由的账号。保存后请求将明确失败，不会回退全局或自动恢复参与名单。')}
                  </div>
                ) : null}
                {providerIds.length ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {providerIds.map(id => {
                      const included = profileProviderIncluded(draft, id)
                      const meta = providerMeta.get(id)
                      const providerAccounts = accounts.filter(account => accountProvider(account) === id)
                      const selected = providerAccounts.filter(account => profileAccountIncluded(draft, account.id)).length
                      const activeIndex = includedProviders.indexOf(id)
                      return (
                        <div key={id} className='fc-inner-block' style={{ display: 'flex', flexDirection: 'column', gap: 8, opacity: included ? 1 : 0.68 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            <div style={{ minWidth: 0, flex: 1 }}>
                              <div style={{ fontSize: 13.5, fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                {included && activeIndex >= 0 ? `#${activeIndex + 1} ` : ''}{providerLabel(id)}
                              </div>
                              <div style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)' }}>
                                {t('{selected} / {total} 个账号参与', { selected, total: providerAccounts.length })}
                                {meta?.accountCount && meta.accountCount !== providerAccounts.length ? ` · ${t('共 {n} 个账号', { n: meta.accountCount })}` : ''}
                              </div>
                            </div>
                            <CommonSwitch
                              checked={included}
                              disabled={saving}
                              onChange={next => mutateProfile(setProfileProviderIncluded(draft, id, next, accounts))}
                            />
                          </div>
                          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                            <SmallButton
                              disabled={!included || activeIndex <= 0 || saving}
                              onClick={() => mutateProfile(moveProfileProvider(draft, id, -1, providerIds, accounts))}
                            >
                              {t('上移')}
                            </SmallButton>
                            <SmallButton
                              disabled={!included || activeIndex < 0 || activeIndex >= includedProviders.length - 1 || saving}
                              onClick={() => mutateProfile(moveProfileProvider(draft, id, 1, providerIds, accounts))}
                            >
                              {t('下移')}
                            </SmallButton>
                            <SmallButton disabled={!included || saving} onClick={() => setAccountProviderId(id)}>
                              {t('账号与顺序')}
                            </SmallButton>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                ) : (
                  <div className='fc-inner-block' style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)' }}>
                    {t('还没有账号，先在账号页添加；有账号的提供商才会出现在这里')}
                  </div>
                )}
              </>
            ) : null}
          </>
        )}
      </BottomSheet>

      <PickerSheet
        open={picker !== null}
        title={
          picker === 'strategy'
            ? t('选择路由策略')
            : picker === 'sticky'
              ? t('选择会话粘滞')
              : picker === 'priority'
                ? t('选择生效优先级')
                : t('选择参与方式')
        }
        options={pickerOptions.map(option => (
          option.value === '__inherit' ? option : { ...option, label: t(option.label) }
        ))}
        value={pickerValue}
        onSelect={value => {
          if (!draft) return
          if (picker === 'strategy') mutateProfile(setProfileRule(draft, 'strategy', value === '__inherit' ? undefined : value))
          else if (picker === 'sticky') mutateProfile(setProfileRule(draft, 'sticky', value === '__inherit' ? undefined : value))
          else if (picker === 'priority') mutateProfile(setProfileRule(draft, 'priority', value === '__inherit' ? undefined : value))
          else if (picker === 'scope') {
            mutateProfile(setProfileScope(draft, value === 'all' ? 'all' : 'selected', (workspace?.providers || []).map(item => item.id)))
          }
          setPicker(null)
        }}
        onClose={() => setPicker(null)}
      />

      {accountSheetProfile && accountProviderId ? (
        <ProviderAccountsSheet
          open={Boolean(accountProviderId)}
          providerId={accountProviderId}
          providerLabel={accountSheetLabel}
          profile={accountSheetProfile}
          accounts={accounts}
          sorting={workspace?.sorting || null}
          onChange={mutateProfile}
          onClose={() => setAccountProviderId(null)}
        />
      ) : null}
    </>
  )
}
