import { useEffect, useMemo, useState } from 'react'
import {
  createCustomProvider,
  fetchAccounts,
  fetchCustomProviders,
  fetchManageModels,
  saveCustomProviderModels,
  updateCustomProvider,
  type Account,
  type CustomProviderRecord,
  type ManageView,
} from '../core/api'
import { addCustomModel, removeCustomProvider } from '../core/models-api'
import {
  buildProviderRail,
  customProviderDraft,
  customProviderSavePayload,
  importCustomModels,
  isCustomProviderId,
  type ProviderRailItem,
} from '../core/models-catalog'
import { providerDisplayName, syncProviderLabels } from '../core/format'
import { t } from '../core/i18n'
import { CUSTOM_PROTOCOL_OPTIONS } from '../core/preset-providers'
import { store } from '../core/store'
import {
  BottomSheet,
  CommonCard,
  CommonSwitch,
  EmptyBlock,
  ListGroup,
  ListItem,
  RecordCard,
  SearchField,
  SectionHeader,
  TonalChip,
} from '../ui/components'
import { GlyphIcon, ProviderAvatar } from '../ui/icons'
import { PickerSheet, PickerTrigger, type PickerOption } from '../ui/pickers'

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function protocolLabel(value?: string): string {
  return CUSTOM_PROTOCOL_OPTIONS.find(item => item.value === value)?.label || value || 'OpenAI - Chat Completions'
}

export function ModelsProviderSheet({
  focus,
  onSelectProvider,
  onClose,
}: {
  focus?: 'custom' | 'create' | 'add-model'
  onSelectProvider?: (provider: string) => void
  onClose: () => void
}) {
  const [manage, setManage] = useState<ManageView | null>(null)
  const [customProviders, setCustomProviders] = useState<CustomProviderRecord[]>([])
  const [accounts, setAccounts] = useState<Account[]>([])
  const [keyword, setKeyword] = useState('')
  const [loading, setLoading] = useState(true)

  const [showCreate, setShowCreate] = useState(focus === 'create')
  const [showAddModel, setShowAddModel] = useState(focus === 'add-model')
  const [editingId, setEditingId] = useState('')
  const [deletingId, setDeletingId] = useState('')
  const [busy, setBusy] = useState(false)

  // 新建 / 编辑自定义提供商
  const [name, setName] = useState('')
  const [protocol, setProtocol] = useState('chat_completions')
  const [baseUrl, setBaseUrl] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [noAuth, setNoAuth] = useState(false)
  const [editEnabled, setEditEnabled] = useState(true)
  const [protocolPickerOpen, setProtocolPickerOpen] = useState(false)
  const [editProtocolPickerOpen, setEditProtocolPickerOpen] = useState(false)

  // 登记自定义模型
  const [modelProvider, setModelProvider] = useState('')
  const [modelId, setModelId] = useState('')
  const [modelProtocol, setModelProtocol] = useState('')
  const [providerPickerOpen, setProviderPickerOpen] = useState(false)
  const [modelProtocolPickerOpen, setModelProtocolPickerOpen] = useState(false)

  const loadAll = async () => {
    try {
      const [manageRes, customRes, accountsRes] = await Promise.all([
        fetchManageModels().catch(() => ({ models: [], mappings: [], providers: [] } as ManageView)),
        fetchCustomProviders().catch(() => ({ providers: [] as CustomProviderRecord[] })),
        fetchAccounts().catch(() => ({ accounts: [] as Account[] })),
      ])
      setManage(manageRes)
      const customs = Array.isArray(customRes?.providers) ? customRes.providers : []
      setCustomProviders(customs)
      setAccounts(Array.isArray(accountsRes?.accounts) ? accountsRes.accounts : [])
      syncProviderLabels([
        ...(manageRes.providers || []),
        ...customs.map(cp => ({ provider: cp.id, providerLabel: cp.name || cp.id })),
      ])
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void loadAll()
  }, [])

  const rail = useMemo(
    () => buildProviderRail(manage?.providers || [], customProviders, manage?.models || []),
    [manage, customProviders],
  )
  const customById = useMemo(() => {
    const map = new Map<string, CustomProviderRecord>()
    for (const cp of customProviders) if (cp.id) map.set(cp.id, cp)
    return map
  }, [customProviders])
  const accountCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const acc of accounts) {
      const provider = String(acc.provider || '')
      if (provider) counts.set(provider, (counts.get(provider) || 0) + 1)
    }
    return counts
  }, [accounts])

  const needle = keyword.trim().toLowerCase()
  const matchProvider = (id: string, label: string, baseUrl?: string) => {
    if (!needle) return true
    return [id, label, baseUrl || '', providerDisplayName(id, label)].some(text => text.toLowerCase().includes(needle))
  }
  const builtinRows = rail.builtin.filter(item => matchProvider(item.id, item.label))
  const customRows = rail.custom.filter(item => matchProvider(item.id, item.label, item.baseUrl))

  const protocolOptions: PickerOption[] = CUSTOM_PROTOCOL_OPTIONS.map(item => ({ value: item.value, label: item.label }))
  const modelProviderOptions: PickerOption[] = [
    ...rail.builtin.map(item => ({
      value: item.id,
      label: item.label,
      subtitle: item.id,
      badge: String(item.count),
    })),
    ...rail.custom.map(item => ({
      value: item.id,
      label: item.label,
      subtitle: item.baseUrl || item.id,
      badge: t('自定义'),
    })),
  ]
  const selectedModelIsCustom = isCustomProviderId(modelProvider)

  const startEdit = (item: ProviderRailItem) => {
    const cp = customById.get(item.id)
    if (!cp) return
    setEditingId(item.id)
    setDeletingId('')
    setName(cp.name || item.label)
    setProtocol(cp.protocol || 'chat_completions')
    setBaseUrl(cp.baseUrl || '')
    setEditEnabled(cp.enabled !== false)
  }

  const handleCreate = async () => {
    if (busy) return
    const trimmedName = name.trim()
    const trimmedBase = baseUrl.trim()
    const trimmedKey = apiKey.trim()
    if (!trimmedName) {
      store.toast(t('请填写提供商名称'), 'danger')
      return
    }
    if (!trimmedBase) {
      store.toast(t('请填写 Base URL'), 'danger')
      return
    }
    if (!noAuth && !trimmedKey) {
      store.toast(t('请填写 API Key，或开启「该上游无需鉴权」'), 'danger')
      return
    }
    setBusy(true)
    try {
      await createCustomProvider({
        name: trimmedName,
        protocol,
        baseUrl: trimmedBase,
        apiKey: noAuth ? '' : trimmedKey,
        noAuth,
      })
      store.toast(t('已创建「{name}」并添加账号', { name: trimmedName }), 'success')
      setName('')
      setBaseUrl('')
      setApiKey('')
      setNoAuth(false)
      setShowCreate(false)
      await loadAll()
      void store.refresh(true)
    } catch (err) {
      store.toast(errText(err), 'danger')
    } finally {
      setBusy(false)
    }
  }

  const handleSaveEdit = async () => {
    if (busy || !editingId) return
    const trimmedName = name.trim()
    const trimmedBase = baseUrl.trim()
    if (!trimmedName) {
      store.toast(t('请填写提供商名称'), 'danger')
      return
    }
    if (!trimmedBase) {
      store.toast(t('请填写 Base URL'), 'danger')
      return
    }
    setBusy(true)
    try {
      const res = await updateCustomProvider({
        id: editingId,
        name: trimmedName,
        protocol,
        baseUrl: trimmedBase,
        enabled: editEnabled,
      })
      if (res?.provider) {
        setCustomProviders(prev => prev.map(cp => (cp.id === editingId ? res.provider! : cp)))
      } else {
        await loadAll()
      }
      store.toast(t('已保存提供商设置'), 'success')
      setEditingId('')
      void store.refresh(true)
    } catch (err) {
      store.toast(errText(err), 'danger')
    } finally {
      setBusy(false)
    }
  }

  const handleDelete = async (item: ProviderRailItem) => {
    if (busy) return
    const cp = customById.get(item.id)
    const label = item.label
    setBusy(true)
    try {
      const res = await removeCustomProvider(item.id)
      const removedAccounts = Number(res?.accountsRemoved) || 0
      store.toast(t('已删除自定义提供商「{name}」（连带清除 {n} 个账号）', {
        name: cp?.name || label,
        n: removedAccounts,
      }), 'success')
      setDeletingId('')
      setEditingId('')
      await loadAll()
      void store.refresh(true)
    } catch (err) {
      store.toast(errText(err), 'danger')
    } finally {
      setBusy(false)
    }
  }

  const handleAddModel = async () => {
    if (busy) return
    const id = modelId.trim()
    if (!modelProvider) {
      store.toast(t('请选择提供商'), 'danger')
      return
    }
    if (!id) {
      store.toast(t('请填写上游模型 ID'), 'danger')
      return
    }
    setBusy(true)
    try {
      if (isCustomProviderId(modelProvider)) {
        const cp = customById.get(modelProvider)
        if (!cp) throw new Error(t('该自定义提供商已不存在（可能已被删除），请刷新后重试'))
        const draft = customProviderDraft(cp)
        let next
        try {
          next = importCustomModels(draft, [id]).draft
        } catch (err) {
          const message = errText(err)
          if (message.startsWith('model_binding_conflict:')) {
            const conflictId = message.slice('model_binding_conflict:'.length)
            throw new Error(t('模型 ID「{id}」在该提供商已有启用绑定，请先关闭它再添加', { id: conflictId }))
          }
          throw err
        }
        if (draft.models.some(model => model.id.toLowerCase() === id.toLowerCase())) {
          throw new Error(t('模型「{name}」已存在（忽略大小写判重）', { name: id }))
        }
        if (modelProtocol) {
          const index = next.models.findIndex(model => model.id.toLowerCase() === id.toLowerCase())
          if (index >= 0) next.models[index] = { ...next.models[index], protocol: modelProtocol }
        }
        const res = await saveCustomProviderModels(customProviderSavePayload(modelProvider, next))
        if (res?.provider) {
          setCustomProviders(prev => prev.map(item => (item.id === modelProvider ? res.provider! : item)))
        }
        store.toast(t('已登记模型 {name}', { name: id }), 'success')
      } else {
        const view = await addCustomModel({ provider: modelProvider, id })
        if (view && typeof view === 'object' && 'models' in view) setManage(view)
        store.toast(t('已登记模型 {name}', { name: id }), 'success')
      }
      setModelId('')
      setShowAddModel(false)
      await loadAll()
      void store.refresh(true)
    } catch (err) {
      store.toast(errText(err), 'danger')
    } finally {
      setBusy(false)
    }
  }

  const pickProviderForModel = (value: string) => {
    setModelProvider(value)
    setModelProtocol('')
  }

  return (
    <BottomSheet open title={t('管理提供商')} onClose={onClose}>
      <CommonCard>
        <SearchField value={keyword} onChange={setKeyword} placeholder={t('搜索提供商…')} inSheet />
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button
            type='button'
            className='fc-btn is-primary is-sm is-pill'
            onClick={() => {
              setShowCreate(prev => !prev)
              setShowAddModel(false)
              setEditingId('')
            }}
          >
            <GlyphIcon name='plus' size={14} />
            <span>{t('新建自定义提供商')}</span>
          </button>
          <button
            type='button'
            className='fc-btn is-tonal is-sm is-pill'
            onClick={() => {
              setShowAddModel(prev => !prev)
              setShowCreate(false)
              setEditingId('')
            }}
          >
            <GlyphIcon name='plus' size={14} />
            <span>{t('添加自定义模型')}</span>
          </button>
        </div>
      </CommonCard>

      {showCreate ? (
        <CommonCard>
          <div style={{ fontSize: 13.5, fontWeight: 700 }}>{t('新建自定义提供商')}</div>
          <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>
            {t('创建自定义 API 端点，同时添加第一个账号')}
          </div>
          <input
            type='text'
            className='fc-input'
            value={name}
            onChange={e => setName(e.target.value)}
            placeholder={t('提供商名称，例如：我的中转站')}
          />
          <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--fc-text-secondary)' }}>{t('接口协议')}</span>
          <PickerTrigger
            valueLabel={protocolLabel(protocol)}
            disabled={busy}
            onClick={() => setProtocolPickerOpen(true)}
            ariaLabel={t('选择接口协议')}
          />
          <input
            type='url'
            className='fc-input fc-mono'
            value={baseUrl}
            onChange={e => setBaseUrl(e.target.value)}
            placeholder={
              protocol === 'anthropic'
                ? 'https://api.anthropic.com'
                : protocol === 'gemini'
                  ? 'https://generativelanguage.googleapis.com'
                  : 'https://api.example.com/v1'
            }
          />
          <input
            type='password'
            className='fc-input fc-mono'
            value={apiKey}
            onChange={e => {
              const next = e.target.value
              setApiKey(next)
              if (next.trim() && noAuth) setNoAuth(false)
            }}
            placeholder={noAuth ? t('已开启无需鉴权，可留空') : t('粘贴你的 API Key')}
          />
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
            <span style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)' }}>{t('该上游无需鉴权')}</span>
            <CommonSwitch
              checked={noAuth}
              onChange={next => {
                setNoAuth(next)
                if (next) setApiKey('')
              }}
            />
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type='button'
              className='fc-btn is-sm'
              style={{ flex: 1 }}
              disabled={busy}
              onClick={() => setShowCreate(false)}
            >
              {t('取消')}
            </button>
            <button
              type='button'
              className='fc-btn is-primary is-sm'
              style={{ flex: 1 }}
              disabled={busy}
              onClick={() => void handleCreate()}
            >
              {busy ? t('保存中…') : t('创建提供商并添加账号')}
            </button>
          </div>
        </CommonCard>
      ) : null}

      {showAddModel ? (
        <CommonCard>
          <div style={{ fontSize: 13.5, fontWeight: 700 }}>{t('添加自定义模型')}</div>
          <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>
            {t('填上游真正认识的那个模型 ID（不是给下游用的名字）')}
          </div>
          <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--fc-text-secondary)' }}>{t('提供商')}</span>
          <PickerTrigger
            valueLabel={
              modelProvider
                ? (modelProviderOptions.find(option => option.value === modelProvider)?.label || modelProvider)
                : t('请选择提供商')
            }
            disabled={busy}
            onClick={() => setProviderPickerOpen(true)}
            ariaLabel={t('选择提供商')}
          />
          <input
            type='text'
            className='fc-input fc-mono'
            value={modelId}
            onChange={e => setModelId(e.target.value)}
            placeholder={t('上游模型 ID，例如 gpt-5.5-preview')}
          />
          {selectedModelIsCustom ? (
            <>
              <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--fc-text-secondary)' }}>{t('请求协议')}</span>
              <PickerTrigger
                valueLabel={modelProtocol ? protocolLabel(modelProtocol) : t('跟随提供商默认')}
                disabled={busy}
                onClick={() => setModelProtocolPickerOpen(true)}
                ariaLabel={t('选择请求协议')}
              />
            </>
          ) : null}
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type='button'
              className='fc-btn is-sm'
              style={{ flex: 1 }}
              disabled={busy}
              onClick={() => setShowAddModel(false)}
            >
              {t('取消')}
            </button>
            <button
              type='button'
              className='fc-btn is-primary is-sm'
              style={{ flex: 1 }}
              disabled={busy}
              onClick={() => void handleAddModel()}
            >
              {busy ? t('保存中…') : t('登记模型')}
            </button>
          </div>
        </CommonCard>
      ) : null}

      {loading && !manage ? (
        <EmptyBlock icon='refresh' title={t('正在加载提供商…')} />
      ) : (
        <>
          {(!needle || builtinRows.length > 0) ? (
            <SectionHeader title={`${t('内置提供商')} (${rail.builtin.length})`} />
          ) : null}
          {builtinRows.length > 0 ? (
            <ListGroup>
              {builtinRows.map(item => (
                <ListItem
                  key={item.id}
                  leading={<ProviderAvatar provider={item.id} label={item.label} size={30} />}
                  title={
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <span>{providerDisplayName(item.id, item.label)}</span>
                      {item.pending ? <TonalChip tone='warning'>{t('待获取')}</TonalChip> : null}
                    </span>
                  }
                  subtitle={`${t('{n} 个模型', { n: item.count })} · ${item.id}`}
                  trailing={
                    <button
                      type='button'
                      className='fc-btn is-sm is-pill'
                      onClick={e => {
                        e.stopPropagation()
                        store.openSheet({ kind: 'models-fetch', providerId: item.id })
                      }}
                    >
                      {t('获取')}
                    </button>
                  }
                  onClick={() => {
                    onSelectProvider?.(item.id)
                    onClose()
                  }}
                />
              ))}
            </ListGroup>
          ) : needle ? null : (
            <EmptyBlock icon='cube' title={t('暂无内置提供商')} description={t('请先添加账号，提供商列表会随账号出现')} />
          )}

          <SectionHeader title={`${t('自定义提供商')} (${rail.custom.length})`} />
          {customRows.length === 0 ? (
            <EmptyBlock
              icon='cube'
              title={needle ? t('没有匹配的自定义提供商') : t('还没有自定义提供商')}
              description={t('可新建自定义提供商（同时创建首个账号），或在上方登记自定义模型')}
            />
          ) : (
            customRows.map(item => {
              const cp = customById.get(item.id)
              const isEditing = editingId === item.id
              const accountsCount = accountCounts.get(item.id) || 0
              return (
                <RecordCard key={item.id}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <ProviderAvatar provider={item.id} label={item.label} size={32} />
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <span style={{ fontSize: 13.5, fontWeight: 700 }}>{item.label}</span>
                        {cp?.enabled === false ? <TonalChip>{t('已停用')}</TonalChip> : null}
                      </div>
                      <div className='fc-mono' style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)', wordBreak: 'break-all' }}>
                        {cp?.baseUrl || item.id}
                      </div>
                      <div style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)' }}>
                        {t('{n} 个模型', { n: item.count })} · {t('账号 {n}', { n: accountsCount })}
                      </div>
                    </div>
                  </div>
                  {isEditing ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      <input
                        type='text'
                        className='fc-input'
                        value={name}
                        onChange={e => setName(e.target.value)}
                        placeholder={t('提供商名称')}
                      />
                      <PickerTrigger
                        valueLabel={protocolLabel(protocol)}
                        disabled={busy}
                        onClick={() => setEditProtocolPickerOpen(true)}
                        ariaLabel={t('选择接口协议')}
                      />
                      <input
                        type='url'
                        className='fc-input fc-mono'
                        value={baseUrl}
                        onChange={e => setBaseUrl(e.target.value)}
                        placeholder='https://api.example.com/v1'
                      />
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                        <span style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)' }}>{t('启用该提供商')}</span>
                        <CommonSwitch checked={editEnabled} onChange={setEditEnabled} />
                      </div>
                      <div style={{ display: 'flex', gap: 8 }}>
                        <button
                          type='button'
                          className='fc-btn is-sm'
                          style={{ flex: 1 }}
                          disabled={busy}
                          onClick={() => setEditingId('')}
                        >
                          {t('取消')}
                        </button>
                        <button
                          type='button'
                          className='fc-btn is-primary is-sm'
                          style={{ flex: 1 }}
                          disabled={busy}
                          onClick={() => void handleSaveEdit()}
                        >
                          {busy ? t('保存中…') : t('保存')}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      <button
                        type='button'
                        className='fc-btn is-tonal is-sm is-pill'
                        onClick={() => store.openSheet({ kind: 'models-fetch', customProviderId: item.id })}
                      >
                        <GlyphIcon name='refresh' size={13} />
                        <span>{t('获取模型')}</span>
                      </button>
                      <button
                        type='button'
                        className='fc-btn is-sm is-pill'
                        onClick={() => {
                          onSelectProvider?.(item.id)
                          onClose()
                        }}
                      >
                        <GlyphIcon name='eye' size={13} />
                        <span>{t('查看模型')}</span>
                      </button>
                      <button
                        type='button'
                        className='fc-btn is-sm is-pill'
                        onClick={() => startEdit(item)}
                      >
                        <GlyphIcon name='edit' size={13} />
                        <span>{t('编辑')}</span>
                      </button>
                      {deletingId === item.id ? (
                        <>
                          <button
                            type='button'
                            className='fc-btn is-sm is-pill'
                            disabled={busy}
                            onClick={() => setDeletingId('')}
                          >
                            {t('取消')}
                          </button>
                          <button
                            type='button'
                            className='fc-btn is-danger is-sm is-pill'
                            disabled={busy}
                            onClick={() => void handleDelete(item)}
                          >
                            {busy ? t('删除中…') : t('确认删除')}
                          </button>
                        </>
                      ) : (
                        <button
                          type='button'
                          className='fc-btn is-danger is-sm is-pill'
                          onClick={() => setDeletingId(item.id)}
                        >
                          <GlyphIcon name='trash' size={13} />
                          <span>{t('删除')}</span>
                        </button>
                      )}
                    </div>
                  )}
                </RecordCard>
              )
            })
          )}
        </>
      )}

      <PickerSheet
        open={protocolPickerOpen}
        title={t('选择接口协议')}
        options={protocolOptions}
        value={protocol}
        onSelect={value => {
          setProtocol(value)
          setProtocolPickerOpen(false)
        }}
        onClose={() => setProtocolPickerOpen(false)}
      />
      <PickerSheet
        open={editProtocolPickerOpen}
        title={t('选择接口协议')}
        options={protocolOptions}
        value={protocol}
        onSelect={value => {
          setProtocol(value)
          setEditProtocolPickerOpen(false)
        }}
        onClose={() => setEditProtocolPickerOpen(false)}
      />
      <PickerSheet
        open={providerPickerOpen}
        title={t('选择提供商')}
        searchable
        searchPlaceholder={t('搜索提供商…')}
        options={modelProviderOptions}
        value={modelProvider}
        onSelect={value => {
          pickProviderForModel(value)
          setProviderPickerOpen(false)
        }}
        onClose={() => setProviderPickerOpen(false)}
      />
      <PickerSheet
        open={modelProtocolPickerOpen}
        title={t('选择请求协议')}
        options={[{ value: '', label: t('跟随提供商默认') }, ...protocolOptions]}
        value={modelProtocol}
        onSelect={value => {
          setModelProtocol(value)
          setModelProtocolPickerOpen(false)
        }}
        onClose={() => setModelProtocolPickerOpen(false)}
      />
    </BottomSheet>
  )
}
