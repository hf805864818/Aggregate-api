import { useEffect, useMemo, useState } from 'react'
import {
  fetchCustomProviders,
  fetchManageModels,
  saveCustomProviderModels,
  saveModelMapping,
  removeModelMapping,
  setModelEnabled,
  type CustomProviderRecord,
  type ManageModel,
  type ManageView,
} from '../core/api'
import { removeCustomModel, setModelCapabilities } from '../core/models-api'
import {
  buildCapabilityDraft,
  buildCapabilityPatch,
  capabilitySourceHint,
  customProviderDraft,
  customProviderSavePayload,
  isCustomProviderId,
  modelAliasMappings,
  modelDefaultReasoning,
  patchCustomModel,
  reasoningOptions,
  removeCustomMapping,
  removeCustomModels,
  setCustomBinding,
  type CapabilityDraft,
  type ModelTestCapabilityKey,
} from '../core/models-catalog'
import { formatUnitPrice, isExplicitFreePrice, pricingSourceLabel, usePricingDisplay } from '../core/pricing'
import { providerDisplayName, syncProviderLabels } from '../core/format'
import { t } from '../core/i18n'
import { store } from '../core/store'
import {
  BottomSheet,
  CommonCard,
  CommonSwitch,
  ConnectedButtonGroup,
  RecordCard,
  SectionHeader,
  TonalChip,
} from '../ui/components'
import { GlyphIcon, ProviderAvatar } from '../ui/icons'
import { PickerSheet, PickerTrigger, type PickerOption } from '../ui/pickers'
import { useConfirm } from '../ui/confirm-dialog'

type ConfigTab = 'mapping' | 'capability' | 'pricing'

const CAP_KEYS: ReadonlyArray<ModelTestCapabilityKey> = [
  'maxInputTokens',
  'maxOutputTokens',
  'supportsToolCall',
  'supportsImages',
  'supportsVideo',
  'supportsReasoning',
]

function capLabel(key: ModelTestCapabilityKey): string {
  switch (key) {
    case 'maxInputTokens': return t('上下文窗口')
    case 'maxOutputTokens': return t('最大输出 Token')
    case 'supportsToolCall': return t('工具调用')
    case 'supportsImages': return t('图片识别')
    case 'supportsVideo': return t('视频识别')
    case 'supportsReasoning': return t('支持思考')
  }
}

function isTokenKey(key: ModelTestCapabilityKey): boolean {
  return key === 'maxInputTokens' || key === 'maxOutputTokens'
}

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export function ModelConfigSheet({ model, onClose }: { model: ManageModel; onClose: () => void }) {
  const pricing = usePricingDisplay()
  const provider = model.provider || ''
  const modelId = model.id || model.name || ''
  const custom = isCustomProviderId(provider)
  const [tab, setTab] = useState<ConfigTab>('mapping')
  const [manage, setManage] = useState<ManageView | null>(null)
  const [customs, setCustoms] = useState<CustomProviderRecord[]>([])
  const [busy, setBusy] = useState(false)
  const [aliasInput, setAliasInput] = useState('')
  const [reasoning, setReasoning] = useState(() => modelDefaultReasoning(model, []))
  const [reasoningPickerOpen, setReasoningPickerOpen] = useState(false)
  const [capDraft, setCapDraft] = useState<CapabilityDraft>(() => buildCapabilityDraft(model.capabilities, model.capOverrides))
  const [draftTouched, setDraftTouched] = useState(false)
  const { confirm, dialog: confirmDialog } = useConfirm()
  const [confirmingDelete, setConfirmingDelete] = useState(false)

  const loadAll = async () => {
    try {
      const [manageRes, customRes] = await Promise.all([
        fetchManageModels().catch(() => null),
        fetchCustomProviders().catch(() => ({ providers: [] as CustomProviderRecord[] })),
      ])
      if (manageRes) {
        setManage(manageRes)
        syncProviderLabels(manageRes.providers || [])
      }
      const list = Array.isArray(customRes?.providers) ? customRes.providers : []
      setCustoms(list)
    } catch {
      /* ignore */
    }
  }

  useEffect(() => {
    void loadAll()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [provider, modelId])

  const customRecord = useMemo(() => customs.find(cp => cp.id === provider) || null, [customs, provider])
  const manageRow = useMemo(() => {
    if (custom) {
      const item = (customRecord?.models || []).find(row => String(row.id || '').toLowerCase() === modelId.toLowerCase())
      return item ? { ...model, enabled: item.enabled !== false, reasoning: item.reasoning ?? '', capabilities: (item.capabilities || null) as Record<string, unknown> | null } : model
    }
    const hit = (manage?.models || []).find(row => row.provider === provider && String(row.id || '').toLowerCase() === modelId.toLowerCase())
    return hit ? { ...model, ...hit } : model
  }, [custom, customRecord, manage, model, modelId, provider])

  const enabled = manageRow.enabled !== false
  const removable = custom || manageRow.source === 'manual'
  const mappings = useMemo(() => modelAliasMappings(manageRow, manage?.mappings || []), [manageRow, manage])
  const defaultReasoning = useMemo(
    () => modelDefaultReasoning({ ...manageRow, ...(custom ? { reasoning: customRecord?.models?.find(item => String(item.id || '').toLowerCase() === modelId.toLowerCase())?.reasoning ?? '' } : {}) }, manage?.mappings || []),
    [manageRow, manage, custom, customRecord, modelId],
  )
  const reasoningCandidates = useMemo(() => {
    const declared = manageRow.reasoningLevels
    const options = reasoningOptions({ reasoningLevels: declared }, manage?.reasoningLevels || null)
    const current = defaultReasoning || reasoning
    return current && !options.includes(current) ? [current, ...options] : options
  }, [manageRow.reasoningLevels, manage?.reasoningLevels, defaultReasoning, reasoning])

  useEffect(() => {
    const next = buildCapabilityDraft(manageRow.capabilities, manageRow.capOverrides)
    setCapDraft(next)
    setDraftTouched(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [provider, modelId, JSON.stringify(manageRow.capabilities || null), JSON.stringify(manageRow.capOverrides || null)])

  useEffect(() => {
    setReasoning(defaultReasoning)
  }, [defaultReasoning])

  const applyCustomSave = async (draft: ReturnType<typeof customProviderDraft>, toastText?: string) => {
    if (!customRecord || !customRecord.id) throw new Error(t('该自定义提供商已不存在（可能已被删除），请刷新后重试'))
    const res = await saveCustomProviderModels(customProviderSavePayload(customRecord.id, draft))
    if (res?.provider) {
      setCustoms(prev => prev.map(cp => (cp.id === customRecord.id ? res.provider! : cp)))
    } else {
      await loadAll()
    }
    if (toastText) store.toast(toastText, 'success')
    void store.refresh(true)
  }

  const reloadManage = (view: ManageView | null | undefined) => {
    if (view && typeof view === 'object' && 'models' in view) setManage(view)
  }

  const toggleEnabled = async (next: boolean) => {
    if (busy) return
    setBusy(true)
    try {
      if (custom) {
        const draft = patchCustomModel(customProviderDraft(customRecord), modelId, { enabled: next })
        await applyCustomSave(draft, next ? t('已启用模型 {id}', { id: modelId }) : t('已停用模型 {id}', { id: modelId }))
      } else {
        const updated = await setModelEnabled({ id: modelId, provider, enabled: next })
        reloadManage(updated)
        store.toast(next ? t('已启用模型 {id}', { id: modelId }) : t('已停用模型 {id}', { id: modelId }), 'success')
        void store.refresh(true)
      }
    } catch (err) {
      store.toast(errText(err), 'danger')
    } finally {
      setBusy(false)
    }
  }

  const saveReasoning = async () => {
    if (busy) return
    setBusy(true)
    try {
      const level = reasoning.trim()
      if (custom) {
        const draft = setCustomBinding(customProviderDraft(customRecord), modelId, modelId, { reasoning: level })
        await applyCustomSave(draft, t('已保存思考等级'))
      } else {
        const updated = await saveModelMapping({ alias: modelId, target: modelId, provider, reasoning: level || null })
        reloadManage(updated)
        store.toast(t('已保存思考等级'), 'success')
        void store.refresh(true)
      }
    } catch (err) {
      store.toast(errText(err), 'danger')
    } finally {
      setBusy(false)
    }
  }

  const addAlias = async () => {
    const alias = aliasInput.trim()
    if (!alias || busy) return
    setBusy(true)
    try {
      if (custom) {
        const draft = setCustomBinding(customProviderDraft(customRecord), alias, modelId, { create: true, enabled: true })
        await applyCustomSave(draft, t('已添加模型别名映射'))
      } else {
        const updated = await saveModelMapping({ alias, target: modelId, provider, enabled: true, create: true })
        reloadManage(updated)
        store.toast(t('已添加模型别名映射'), 'success')
        void store.refresh(true)
      }
      setAliasInput('')
    } catch (err) {
      store.toast(errText(err), 'danger')
    } finally {
      setBusy(false)
    }
  }

  const toggleAlias = async (alias: string, target: string, next: boolean) => {
    if (busy) return
    setBusy(true)
    try {
      if (custom) {
        const draft = setCustomBinding(customProviderDraft(customRecord), alias, target, { enabled: next })
        await applyCustomSave(draft)
      } else {
        const updated = await saveModelMapping({ alias, target, provider, enabled: next })
        reloadManage(updated)
        void store.refresh(true)
      }
    } catch (err) {
      store.toast(errText(err), 'danger')
    } finally {
      setBusy(false)
    }
  }

  const deleteAlias = async (alias: string, target: string) => {
    if (busy) return
    setBusy(true)
    try {
      if (custom) {
        const draft = removeCustomMapping(customProviderDraft(customRecord), alias, target)
        await applyCustomSave(draft, t('已移除映射'))
      } else {
        const updated = await removeModelMapping({ alias, target, provider })
        reloadManage(updated)
        store.toast(t('已移除映射'), 'success')
        void store.refresh(true)
      }
    } catch (err) {
      store.toast(errText(err), 'danger')
    } finally {
      setBusy(false)
    }
  }

  const requestDeleteAlias = async (alias: string, target: string) => {
    const ok = await confirm({
      title: t('删除模型映射？'),
      message: t('将删除别名「{alias}」到「{target}」的映射，之后使用该别名的请求不再转发到当前模型。', {
        alias,
        target,
      }),
      confirmLabel: t('删除'),
      danger: true,
    })
    if (ok) await deleteAlias(alias, target)
  }

  const saveCapabilities = async () => {
    if (busy) return
    const { patch, errorKey } = buildCapabilityPatch(capDraft)
    if (errorKey) {
      store.toast(t('{label} 需要 1 ~ 100000000 之间的整数', { label: capLabel(errorKey) }), 'danger')
      return
    }
    setBusy(true)
    try {
      if (custom) {
        const draft = patchCustomModel(customProviderDraft(customRecord), modelId, { capabilities: patch })
        await applyCustomSave(draft, t('已保存模型能力'))
      } else {
        const updated = await setModelCapabilities({ provider, id: modelId, capabilities: patch })
        reloadManage(updated)
        store.toast(t('已保存模型能力'), 'success')
        void store.refresh(true)
      }
      setDraftTouched(false)
    } catch (err) {
      store.toast(errText(err), 'danger')
    } finally {
      setBusy(false)
    }
  }

  const deleteModel = async () => {
    if (busy) return
    if (!removable) return
    setBusy(true)
    try {
      if (custom) {
        if (!customRecord) throw new Error(t('该自定义提供商已不存在（可能已被删除），请刷新后重试'))
        const { draft, removed } = removeCustomModels(customProviderDraft(customRecord), [modelId])
        if (removed <= 0) throw new Error(t('该提供商的清单里没有模型「{name}」', { name: modelId }))
        const res = await saveCustomProviderModels(customProviderSavePayload(provider, draft))
        if (res?.provider) {
          setCustoms(prev => prev.map(cp => (cp.id === provider ? res.provider! : cp)))
        }
      } else {
        const updated = await removeCustomModel({ provider, id: modelId })
        reloadManage(updated)
      }
      store.toast(t('模型已移除'), 'success')
      void store.refresh(true)
      onClose()
    } catch (err) {
      store.toast(errText(err), 'danger')
    } finally {
      setBusy(false)
      setConfirmingDelete(false)
    }
  }

  const reasoningPickerOptions: PickerOption[] = [
    { value: '', label: t('不覆盖') },
    ...reasoningCandidates.map(level => ({ value: level, label: level })),
  ]

  const p = manageRow.pricing || null
  const eff = p?.effective || p?.base
  const srcCurrency = eff?.currency || p?.currency || 'usd'
  const priceText = p?.priced && eff
    ? isExplicitFreePrice(p)
      ? t('免费')
      : `${formatUnitPrice(eff.input, pricing.currency, pricing.exchangeRate, srcCurrency)} / ${formatUnitPrice(eff.output, pricing.currency, pricing.exchangeRate, srcCurrency)}`
    : t('未定价')
  const sourceText = p?.priced ? pricingSourceLabel(p.source) : null

  return (
    <BottomSheet open title={t('模型配置')} onClose={onClose}>
      <CommonCard>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <ProviderAvatar provider={provider} label={model.providerLabel} size={38} />
          <div style={{ minWidth: 0, flex: 1 }}>
            <div className='fc-mono' style={{ fontSize: 14, fontWeight: 700, wordBreak: 'break-all' }}>{modelId}</div>
            <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>
              {providerDisplayName(provider, model.providerLabel)}
              {custom ? ` · ${t('自定义提供商')}` : manageRow.source === 'manual' ? ` · ${t('手动登记')}` : ''}
            </div>
          </div>
          <CommonSwitch checked={enabled} disabled={busy} onChange={next => void toggleEnabled(next)} />
        </div>
        <ConnectedButtonGroup
          inCard
          options={[
            { id: 'mapping', label: t('映射与等级') },
            { id: 'capability', label: t('能力') },
            { id: 'pricing', label: t('计价') },
          ]}
          value={tab}
          onChange={setTab}
        />
      </CommonCard>

      {tab === 'mapping' ? (
        <>
          <SectionHeader title={t('默认绑定')} />
          <CommonCard>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <span style={{ fontSize: 13, fontWeight: 600 }}>{t('思考等级')}</span>
              <TonalChip>{defaultReasoning || t('不覆盖')}</TonalChip>
            </div>
            <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>
              {t('设置后覆盖下游请求中的思考等级；不覆盖则保留下游参数。')}
            </span>
            <PickerTrigger
              valueLabel={reasoning ? reasoning : t('不覆盖')}
              disabled={busy}
              onClick={() => setReasoningPickerOpen(true)}
              ariaLabel={t('选择思考等级')}
            />
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type='button'
                className='fc-btn is-sm'
                style={{ flex: 1 }}
                disabled={busy || reasoning === defaultReasoning}
                onClick={() => setReasoning(defaultReasoning)}
              >
                {t('重置')}
              </button>
              <button
                type='button'
                className='fc-btn is-primary is-sm'
                style={{ flex: 1 }}
                disabled={busy || reasoning === defaultReasoning}
                onClick={() => void saveReasoning()}
              >
                {t('保存思考等级')}
              </button>
            </div>
          </CommonCard>

          <SectionHeader title={`${t('别名映射')} (${mappings.filter(item => !item.isDefault).length})`} />
          <CommonCard>
            <div style={{ display: 'flex', gap: 8 }}>
              <input
                type='text'
                className='fc-input'
                style={{ flex: 1 }}
                value={aliasInput}
                onChange={e => setAliasInput(e.target.value)}
                placeholder={t('新增对外别名，例如 gpt-4o')}
              />
              <button
                type='button'
                className='fc-btn is-primary is-sm is-pill'
                disabled={busy || !aliasInput.trim()}
                onClick={() => void addAlias()}
              >
                {t('添加')}
              </button>
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)' }}>
              {t('别名映射到当前模型：下游请求别名时转发到此模型。')}
            </div>
          </CommonCard>
          {mappings.filter(item => !item.isDefault).length === 0 ? (
            <div className='fc-inner-block' style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)' }}>
              {t('暂无额外别名映射')}
            </div>
          ) : (
            mappings.filter(item => !item.isDefault).map(item => (
              <RecordCard key={`${item.alias}→${item.target}`}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div className='fc-mono' style={{ fontSize: 13, fontWeight: 700 }}>{item.alias}</div>
                    <div className='fc-mono' style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)' }}>
                      → {item.target}{item.reasoning ? ` · ${t('思考等级')} ${item.reasoning}` : ''}
                    </div>
                  </div>
                  <CommonSwitch
                    checked={item.enabled}
                    disabled={busy}
                    onChange={next => void toggleAlias(item.alias, item.target, next)}
                  />
                  <button
                    type='button'
                    className='fc-btn is-danger is-sm is-pill'
                    disabled={busy}
                    onClick={() => void requestDeleteAlias(item.alias, item.target)}
                    aria-label={t('删除映射')}
                  >
                    <GlyphIcon name='trash' size={13} />
                  </button>
                </div>
              </RecordCard>
            ))
          )}
        </>
      ) : null}

      {tab === 'capability' ? (
        <>
          <SectionHeader title={t('能力位覆盖')} />
          <CommonCard>
            <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', lineHeight: 1.55 }}>
              {t('能力位只影响对下游声明的能力（/v1/models 与管理页），不改路由与转发行为。留空表示恢复继承或未声明。')}
            </div>
            {CAP_KEYS.map(key => (
              <div key={key} style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span style={{ fontSize: 12.5, fontWeight: 600 }}>{capLabel(key)}</span>
                  {capabilitySourceHint(manageRow, key) ? (
                    <TonalChip>{capabilitySourceHint(manageRow, key)}</TonalChip>
                  ) : null}
                </div>
                {isTokenKey(key) ? (
                  <input
                    type='number'
                    inputMode='numeric'
                    className='fc-input fc-mono'
                    min={1}
                    max={100000000}
                    value={capDraft[key]}
                    onChange={e => {
                      setDraftTouched(true)
                      setCapDraft(prev => ({ ...prev, [key]: e.target.value }))
                    }}
                    placeholder={t('继承（留空）')}
                  />
                ) : (
                  <ConnectedButtonGroup
                    options={[
                      { id: 'inherit', label: t('继承') },
                      { id: 'on', label: t('支持') },
                      { id: 'off', label: t('不支持') },
                    ]}
                    value={capDraft[key] || 'inherit'}
                    onChange={value => {
                      setDraftTouched(true)
                      setCapDraft(prev => ({ ...prev, [key]: value }))
                    }}
                  />
                )}
              </div>
            ))}
            <button
              type='button'
              className='fc-btn is-primary'
              disabled={busy || !draftTouched}
              onClick={() => void saveCapabilities()}
            >
              {busy ? t('保存中…') : t('保存能力位')}
            </button>
          </CommonCard>
        </>
      ) : null}

      {tab === 'pricing' ? (
        <>
          <SectionHeader title={t('模型计价')} />
          <CommonCard>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <span style={{ fontSize: 13, fontWeight: 600 }}>{t('当前计价')}</span>
              <TonalChip tone={p?.priced ? 'primary' : 'neutral'}>{priceText}</TonalChip>
            </div>
            {sourceText ? (
              <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>
                {t('来源')}：{sourceText}
              </div>
            ) : null}
            <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', lineHeight: 1.55 }}>
              {t('输入 / 输出价格按每百万 Token 计。点击下方按钮打开计价设置，可覆盖模型或提供商级价格。')}
            </div>
            <button
              type='button'
              className='fc-btn is-primary'
              onClick={() => {
                onClose()
                store.openSheet({ kind: 'pricing', provider, model: modelId, pricing: p })
              }}
            >
              <GlyphIcon name='dollar' size={15} />
              <span>{t('设置计价')}</span>
            </button>
          </CommonCard>
        </>
      ) : null}

      {removable ? (
        <CommonCard>
          <div style={{ fontSize: 13.5, fontWeight: 700 }}>
            {custom ? t('移除自定义模型') : t('移除此模型登记')}
          </div>
          <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', lineHeight: 1.55 }}>
            {formatRemovableHint(custom)}
          </div>
          {confirmingDelete ? (
            <>
              <div style={{ fontSize: 12.5, color: 'var(--fc-danger)', fontWeight: 600, lineHeight: 1.55 }}>
                {t('确定删除模型「{id}」？别名映射也会一并移除，操作不可撤销。', { id: modelId })}
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type='button'
                  className='fc-btn is-sm'
                  style={{ flex: 1 }}
                  disabled={busy}
                  onClick={() => setConfirmingDelete(false)}
                >
                  {t('取消')}
                </button>
                <button
                  type='button'
                  className='fc-btn is-danger is-sm'
                  style={{ flex: 1 }}
                  disabled={busy}
                  onClick={() => void deleteModel()}
                >
                  {busy ? t('删除中…') : t('确认删除')}
                </button>
              </div>
            </>
          ) : (
            <button
              type='button'
              className='fc-btn is-danger'
              disabled={busy}
              onClick={() => setConfirmingDelete(true)}
            >
              <GlyphIcon name='trash' size={15} />
              <span>{custom ? t('移除自定义模型') : t('移除此模型登记')}</span>
            </button>
          )}
        </CommonCard>
      ) : null}

      <PickerSheet
        open={reasoningPickerOpen}
        title={t('选择思考等级')}
        options={reasoningPickerOptions}
        value={reasoning}
        onSelect={value => {
          setReasoning(value)
          setReasoningPickerOpen(false)
        }}
        onClose={() => setReasoningPickerOpen(false)}
      />
      {confirmDialog}
    </BottomSheet>
  )
}

function formatRemovableHint(custom: boolean): string {
  return custom
    ? t('从该自定义提供商移除该模型，并删除指向它的别名映射。')
    : t('手动登记的上游模型；移除它会直接删掉这条登记')
}
