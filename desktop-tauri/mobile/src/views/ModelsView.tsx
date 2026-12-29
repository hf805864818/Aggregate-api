import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import {
  fetchCustomProviders,
  fetchManageModels,
  refreshModelsCatalog,
  saveCustomProviderModels,
  setModelEnabled,
  type CustomProviderRecord,
  type ManageModel,
  type ManageView,
} from '../core/api'
import {
  buildCustomManageModels,
  buildProviderRail,
  customProviderDraft,
  customProviderSavePayload,
  filterModelsByProviderKeyword,
  isCustomProviderId,
  patchCustomModel,
} from '../core/models-catalog'
import {
  allModelsSelected,
  collectBatchMappings,
  hiddenSelectedCount,
  modelRowKey,
  selectAllModels,
  selectedModelsOf,
  toggleModelSelection,
} from '../core/models-batch'
import { copyText, providerDisplayName, syncProviderLabels } from '../core/format'
import { t } from '../core/i18n'
import { formatUnitPrice, isExplicitFreePrice, pricingSourceLabel, syncPricingDisplay, usePricingDisplay } from '../core/pricing'
import { serverIdentity } from '../core/servers'
import { store, useStore } from '../core/store'
import {
  CommonScaffold,
  CommonSwitch,
  EmptyBlock,
  RecordCard,
  SearchField,
  TonalChip,
  TonalIconButton,
} from '../ui/components'
import { GlyphIcon, ProviderAvatar } from '../ui/icons'
import { PickerSheet, PickerTrigger, type PickerOption } from '../ui/pickers'
import { FingerprintBadge } from './models-fingerprint'
import { ModelsBatchSheet } from './models-batch-sheet'

const PAGE_SIZE = 50

export function ModelsView() {
  const { server, revision, navTabs } = useStore()
  const pricing = usePricingDisplay()
  const [manage, setManage] = useState<ManageView | null>(null)
  const [customProviders, setCustomProviders] = useState<CustomProviderRecord[]>([])
  const [keyword, setKeyword] = useState('')
  const [providerFilter, setProviderFilter] = useState('all')
  const [providerPickerOpen, setProviderPickerOpen] = useState(false)
  const [visibleLimit, setVisibleLimit] = useState(PAGE_SIZE)
  const [selectionMode, setSelectionMode] = useState(false)
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set())
  const [batchOpen, setBatchOpen] = useState(false)
  // OEM：右上角刷新图标一键拉取全部内置提供商的模型目录（等价于打开「获取模型」抽屉并点全部刷新）
  const [catalogRefreshing, setCatalogRefreshing] = useState(false)
  const handleOneClickRefresh = async () => {
    if (catalogRefreshing) return
    setCatalogRefreshing(true)
    try {
      const res = await refreshModelsCatalog({})
      const results = Array.isArray(res?.results) ? res.results : []
      const failed = results.filter(item => item.status === 'failed').length
      const succeeded = results.filter(item => item.status === 'refreshed').length
      if (failed > 0) store.toast(t('获取完成：成功 {ok}，失败 {fail}', { ok: succeeded, fail: failed }), failed === results.length ? 'danger' : 'info')
      else store.toast(t('已获取 {n} 家模型目录', { n: succeeded || results.length || 1 }), 'success')
      await loadModels()
      void store.refresh(true)
    } catch (err) {
      store.toast(err instanceof Error ? err.message : t('获取模型目录失败'), 'danger')
    } finally {
      setCatalogRefreshing(false)
    }
  }
  const longPressTimer = useRef<number | null>(null)
  const longPressStart = useRef<{ x: number; y: number } | null>(null)
  const longPressFired = useRef(false)

  const loadModels = async (signal?: AbortSignal) => {
    const id = serverIdentity()
    if (!server?.base) return
    try {
      const [res, customRes] = await Promise.all([
        fetchManageModels(signal),
        fetchCustomProviders(signal).catch(() => ({ providers: [] as CustomProviderRecord[] })),
      ])
      if (serverIdentity() !== id) return
      const customs = Array.isArray(customRes?.providers) ? customRes.providers : []
      syncProviderLabels([
        ...(res.providers || []),
        ...customs.map(cp => ({ provider: cp.id, providerLabel: cp.name || cp.id })),
      ])
      const extra = res as {
        pricingSettings?: {
          currency?: 'usd' | 'cny'
          fx?: { rate: number; updatedAt: number; stale: boolean; fallback: boolean }
        }
      }
      if (extra?.pricingSettings) {
        syncPricingDisplay({
          currency: extra.pricingSettings.currency,
          exchangeRate: extra.pricingSettings.fx?.rate,
          fx: extra.pricingSettings.fx,
        })
      }
      setManage(res)
      setCustomProviders(customs)
    } catch {
      /* ignore */
    }
  }

  useEffect(() => {
    const ac = new AbortController()
    void loadModels(ac.signal)
    return () => ac.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revision, server?.base])

  const models = useMemo(
    () => [...(manage?.models || []), ...buildCustomManageModels(customProviders)],
    [manage?.models, customProviders],
  )

  const rail = useMemo(
    () => buildProviderRail(manage?.providers || [], customProviders, models),
    [manage?.providers, customProviders, models],
  )
  const allProviders = useMemo(() => [...rail.builtin, ...rail.custom], [rail])

  const filteredModels = useMemo(
    () => filterModelsByProviderKeyword(models, providerFilter, keyword, providerDisplayName),
    [models, providerFilter, keyword],
  )

  useEffect(() => {
    setVisibleLimit(PAGE_SIZE)
  }, [keyword, providerFilter])

  const shownModels = useMemo(() => filteredModels.slice(0, visibleLimit), [filteredModels, visibleLimit])
  const hasMoreModels = shownModels.length < filteredModels.length
  const selectedModels = useMemo(() => selectedModelsOf(models, selectedKeys), [models, selectedKeys])
  const hiddenSelected = useMemo(() => hiddenSelectedCount(filteredModels, selectedKeys), [filteredModels, selectedKeys])
  const allFilteredSelected = useMemo(() => allModelsSelected(filteredModels, selectedKeys), [filteredModels, selectedKeys])
  const allMappings = useMemo(
    () => collectBatchMappings(manage?.mappings || [], customProviders),
    [manage?.mappings, customProviders],
  )

  useEffect(() => {
    if (!selectionMode) return
    const present = new Set(models.filter(m => m.id || m.name).map(modelRowKey))
    setSelectedKeys(prev => {
      let changed = false
      const next = new Set<string>()
      for (const key of prev) {
        if (present.has(key)) next.add(key)
        else changed = true
      }
      return changed ? next : prev
    })
  }, [models, selectionMode])

  const clearLongPress = () => {
    if (longPressTimer.current !== null) {
      window.clearTimeout(longPressTimer.current)
      longPressTimer.current = null
    }
    longPressStart.current = null
  }

  useEffect(
    () => () => {
      if (longPressTimer.current !== null) window.clearTimeout(longPressTimer.current)
    },
    [],
  )

  const enterSelection = (initialKey?: string) => {
    clearLongPress()
    setSelectionMode(true)
    setSelectedKeys(initialKey ? new Set([initialKey]) : new Set())
  }

  const exitSelection = () => {
    clearLongPress()
    setSelectionMode(false)
    setSelectedKeys(new Set())
    setBatchOpen(false)
  }

  const toggleSelected = (key: string) => {
    setSelectedKeys(prev => toggleModelSelection(prev, key))
  }

  const onCardPointerDown = (event: ReactPointerEvent, model: ManageModel) => {
    if (selectionMode) return
    const target = event.target as HTMLElement | null
    if (target?.closest('button, a, input, select, textarea')) return
    const id = model.id || model.name || ''
    if (!id) return
    clearLongPress()
    longPressFired.current = false
    longPressStart.current = { x: event.clientX, y: event.clientY }
    longPressTimer.current = window.setTimeout(() => {
      longPressTimer.current = null
      longPressFired.current = true
      enterSelection(modelRowKey(model))
    }, 480)
  }

  const onCardPointerMove = (event: ReactPointerEvent) => {
    if (!longPressStart.current) return
    if (Math.hypot(event.clientX - longPressStart.current.x, event.clientY - longPressStart.current.y) > 10) {
      clearLongPress()
    }
  }

  const onCardClick = (model: ManageModel) => {
    if (longPressFired.current) {
      longPressFired.current = false
      return
    }
    if (selectionMode) {
      toggleSelected(modelRowKey(model))
      return
    }
    store.openSheet({ kind: 'model-config', model })
  }

  const activeProvider = providerFilter === 'all' ? null : allProviders.find(item => item.id === providerFilter) || null
  const providerLabel = (id: string) => activeProvider?.id === id ? activeProvider.label : providerDisplayName(id)

  const handleToggleModel = async (m: ManageModel, next: boolean) => {
    const id = m.id || m.name || ''
    const provider = m.provider || ''
    if (!id) return
    if (isCustomProviderId(provider)) {
      const targetProvider = customProviders.find(cp => cp.id === provider)
      if (!targetProvider) return
      setCustomProviders(prev =>
        prev.map(cp =>
          cp.id === provider
            ? {
                ...cp,
                models: (cp.models || []).map(item =>
                  String(item.id || '').trim().toLowerCase() === id.toLowerCase() ? { ...item, enabled: next } : item,
                ),
              }
            : cp,
        ),
      )
      try {
        const draft = patchCustomModel(customProviderDraft(targetProvider), id, { enabled: next })
        const res = await saveCustomProviderModels(customProviderSavePayload(provider, draft))
        if (res?.provider) {
          setCustomProviders(prev => prev.map(cp => (cp.id === provider ? res.provider! : cp)))
        }
        store.toast(next ? t('已启用模型 {id}', { id }) : t('已停用模型 {id}', { id }), 'success')
      } catch (err) {
        store.toast(err instanceof Error ? err.message : t('修改模型状态失败'), 'danger')
        void loadModels()
      }
      return
    }
    setManage(prev =>
      prev
        ? {
            ...prev,
            models: (prev.models || []).map(item =>
              item.id === m.id && item.provider === m.provider ? { ...item, enabled: next } : item,
            ),
          }
        : prev,
    )
    try {
      const updated = await setModelEnabled({ id, provider, enabled: next })
      if (updated && typeof updated === 'object' && 'models' in updated) {
        setManage(updated as ManageView)
      }
      store.toast(next ? t('已启用模型 {id}', { id }) : t('已停用模型 {id}', { id }), 'success')
    } catch (err) {
      store.toast(err instanceof Error ? err.message : t('修改模型状态失败'), 'danger')
      void loadModels()
    }
  }

  const providerOptions: PickerOption[] = [
    {
      value: 'all',
      label: t('全部提供商'),
      subtitle: t('共 {n} 个模型', { n: models.length }),
    },
    ...rail.builtin.map(item => ({
      value: item.id,
      label: providerDisplayName(item.id, item.label),
      subtitle: `${t('{n} 个模型', { n: item.count })} · ${item.id}`,
      badge: item.pending ? t('待获取') : undefined,
    })),
    ...rail.custom.map(item => ({
      value: item.id,
      label: item.label,
      subtitle: item.baseUrl || item.id,
      badge: item.pending ? t('待添加') : undefined,
    })),
  ]

  const emptyActions = () => {
    if (models.length === 0) {
      return (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'center' }}>
          <button
            type='button'
            className='fc-btn is-primary is-sm is-pill'
            onClick={() => store.openSheet({ kind: 'models-fetch' })}
          >
            <GlyphIcon name='refresh' size={14} />
            <span>{t('获取模型')}</span>
          </button>
          <button
            type='button'
            className='fc-btn is-sm is-pill'
            onClick={() => store.openSheet({ kind: 'models-providers', onSelectProvider: setProviderFilter })}
          >
            <GlyphIcon name='sliders' size={14} />
            <span>{t('管理提供商')}</span>
          </button>
        </div>
      )
    }
    if (providerFilter !== 'all' && activeProvider) {
      return (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'center' }}>
          <button
            type='button'
            className='fc-btn is-primary is-sm is-pill'
            onClick={() =>
              store.openSheet({
                kind: 'models-fetch',
                ...(isCustomProviderId(providerFilter) ? { customProviderId: providerFilter } : { providerId: providerFilter }),
              })
            }
          >
            <GlyphIcon name='refresh' size={14} />
            <span>{t('获取上游模型')}</span>
          </button>
          <button
            type='button'
            className='fc-btn is-sm is-pill'
            onClick={() => store.openSheet({ kind: 'models-providers', focus: 'add-model', onSelectProvider: setProviderFilter })}
          >
            <GlyphIcon name='plus' size={14} />
            <span>{t('添加模型')}</span>
          </button>
        </div>
      )
    }
    return undefined
  }

  const stickyHeader = selectionMode ? (
    <div className='fc-batch-select-head'>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
        <span className='fc-batch-select-count'>
          {t('已选 {count} 个', { count: selectedModels.length })}
        </span>
        {hiddenSelected > 0 ? (
          <span className='fc-batch-select-hint'>
            {t('含 {count} 个筛选外', { count: hiddenSelected })}
          </span>
        ) : null}
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flex: 'none' }}>
        <button
          type='button'
          className='fc-filter-pill'
          disabled={allFilteredSelected || filteredModels.length === 0}
          title={t('全选当前筛选结果')}
          onClick={() => setSelectedKeys(prev => selectAllModels(filteredModels, prev, true))}
        >
          {t('全选（{n}）', { n: filteredModels.length })}
        </button>
        <button
          type='button'
          className='fc-filter-pill'
          disabled={selectedKeys.size === 0}
          onClick={() => setSelectedKeys(new Set())}
        >
          {t('清空')}
        </button>
      </div>
    </div>
  ) : (
    <>
      <SearchField
        value={keyword}
        onChange={setKeyword}
        placeholder={t('搜索模型 ID、别名或提供商…')}
      />
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <PickerTrigger
            valueLabel={
              activeProvider
                ? (activeProvider.custom ? activeProvider.label : providerDisplayName(activeProvider.id, activeProvider.label))
                : t('全部提供商')
            }
            onClick={() => setProviderPickerOpen(true)}
            ariaLabel={t('按提供商筛选')}
          />
        </div>
        <button
          type='button'
          className='fc-btn is-sm is-pill'
          onClick={() => store.openSheet({ kind: 'models-providers', onSelectProvider: setProviderFilter })}
        >
          <GlyphIcon name='sliders' size={14} />
          <span>{t('管理提供商')}</span>
        </button>
      </div>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '0 4px',
          fontSize: 12.5,
          color: 'var(--fc-text-secondary)',
        }}
      >
        <span>{t('共 {n} 个模型', { n: filteredModels.length })}</span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          {filteredModels.length > 0 ? (
            <button
              type='button'
              style={{
                border: 'none',
                background: 'transparent',
                color: 'var(--fc-primary)',
                fontWeight: 600,
                cursor: 'pointer',
                padding: 0,
              }}
              onClick={() => enterSelection()}
            >
              {t('批量')}
            </button>
          ) : null}
          <button
            type='button'
            style={{
              border: 'none',
              background: 'transparent',
              color: 'var(--fc-primary)',
              fontWeight: 600,
              cursor: 'pointer',
              padding: 0,
            }}
            onClick={() => store.openSheet({ kind: 'model-fingerprint', models })}
          >
            {t('模型指纹')} →
          </button>
          <button
            type='button'
            style={{
              border: 'none',
              background: 'transparent',
              color: 'var(--fc-primary)',
              fontWeight: 600,
              cursor: 'pointer',
              padding: 0,
            }}
            onClick={() => store.openSheet({ kind: 'model-mappings' })}
          >
            {t('别名映射 ({n})', { n: manage?.mappings?.length || 0 })} →
          </button>
        </div>
      </div>
    </>
  )

  return (
    <CommonScaffold
      title={t('模型')}
      onBack={navTabs.includes('models') ? undefined : () => store.returnFromSubPage()}
      stickyHeader={stickyHeader}
      actions={
        selectionMode ? (
          <TonalIconButton icon='close' label={t('取消')} onClick={exitSelection} />
        ) : (
          <>
            <TonalIconButton
              icon='dollar'
              label={t('计价')}
              onClick={() => store.openSheet({ kind: 'pricing' })}
            />
            <TonalIconButton
              icon='route'
              label={t('映射')}
              onClick={() => store.openSheet({ kind: 'model-mappings' })}
            />
            <TonalIconButton
              icon='refresh'
              label={t('获取模型')}
              onClick={() => void handleOneClickRefresh()}
              disabled={catalogRefreshing}
              title={t('一键刷新全部模型目录')}
            />
          </>
        )
      }
    >
      {filteredModels.length === 0 ? (
        keyword.trim() ? (
          <EmptyBlock
            icon='cube'
            title={t('没有找到匹配的模型')}
            description={t('请尝试其他关键词或切换提供商')}
          />
        ) : (
          <EmptyBlock
            icon='cube'
            title={activeProvider ? t('该提供商暂无模型') : t('暂无可管理模型')}
            description={
              activeProvider
                ? t('可手动登记自定义模型，或从上游获取模型目录')
                : t('请确认已添加账号并点击右上角获取模型')
            }
            action={emptyActions()}
          />
        )
      ) : (
        <>
          {shownModels.map((m, idx) => {
            const id = m.id || m.name || `model-${idx}`
            const enabled = m.enabled !== false
            const rowKey = modelRowKey(m)
            const selected = selectionMode && selectedKeys.has(rowKey)
            const p = m.pricing
            const eff = p?.effective || p?.base
            const srcCurrency = eff?.currency || p?.currency || 'usd'
            const priceText =
              p?.priced && eff
                ? isExplicitFreePrice(p)
                  ? t('免费')
                  : `${formatUnitPrice(eff.input, pricing.currency, pricing.exchangeRate, srcCurrency)} / ${formatUnitPrice(eff.output, pricing.currency, pricing.exchangeRate, srcCurrency)}`
                : t('未定价')
            const sourceText = p?.priced ? pricingSourceLabel(p.source) : null
            return (
              <div
                key={`${m.provider || 'p'}-${id}-${idx}`}
                className={`fc-batch-card-wrap ${selected ? 'is-selected' : ''}`}
                onPointerDown={event => onCardPointerDown(event, m)}
                onPointerMove={onCardPointerMove}
                onPointerUp={clearLongPress}
                onPointerLeave={clearLongPress}
                onPointerCancel={clearLongPress}
                onContextMenu={event => event.preventDefault()}
              >
              <RecordCard onClick={() => onCardClick(m)}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, flex: 1 }}>
                    {selectionMode ? (
                      <span
                        aria-hidden='true'
                        style={{
                          width: 22,
                          height: 22,
                          borderRadius: '50%',
                          border: selected ? 'none' : '1.5px solid var(--fc-border, #9aa0a6)',
                          background: selected ? 'var(--fc-primary)' : 'transparent',
                          color: '#fff',
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          flexShrink: 0,
                          fontSize: 13,
                          fontWeight: 700,
                        }}
                      >
                        {selected ? '✓' : ''}
                      </span>
                    ) : null}
                    <ProviderAvatar provider={m.provider} label={m.providerLabel} size={34} />
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div
                        className='fc-mono'
                        style={{
                          fontSize: 13.5,
                          fontWeight: 700,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {id}
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', marginTop: 2, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <span>
                          {providerDisplayName(m.provider, m.providerLabel)}
                          {m.aliases?.length ? ` · ${t('别名')} ${m.aliases.join(', ')}` : ''}
                        </span>
                        <FingerprintBadge
                          provider={m.provider || ''}
                          modelId={id}
                          onClick={() => store.openSheet({ kind: 'model-fingerprint', model: m, models })}
                        />
                      </div>
                    </div>
                  </div>
                  {selectionMode ? null : (
                    <div onClick={e => e.stopPropagation()}>
                      <CommonSwitch checked={enabled} onChange={next => void handleToggleModel(m, next)} />
                    </div>
                  )}
                </div>

                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    flexWrap: 'wrap',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }} onClick={e => e.stopPropagation()}>
                    <button
                      type='button'
                      className='fc-btn is-sm is-pill'
                      style={{ background: p?.priced ? 'var(--fc-inset)' : 'transparent' }}
                      title={sourceText ? `${sourceText} · ${priceText}/M` : t('设置模型计价')}
                      onClick={() =>
                        store.openSheet({
                          kind: 'pricing',
                          provider: m.provider || '',
                          model: id,
                          pricing: p || null,
                        })
                      }
                    >
                      <GlyphIcon name='dollar' size={13} />
                      <span className='fc-mono'>{priceText}</span>
                      {p?.inPeak ? <span>{t('Peak')}</span> : null}
                    </button>
                    {m.supports_image_generation ? <TonalChip tone='primary'>{t('生图')}</TonalChip> : null}
                    {!m.supports_image_generation && m.supports_image_editing ? <TonalChip tone='primary'>{t('改图')}</TonalChip> : null}
                    {m.supports_embeddings || m.kind === 'embedding' ? <TonalChip tone='primary'>{t('嵌入')}</TonalChip> : null}
                    {m.supports_rerank || m.kind === 'rerank' ? <TonalChip tone='primary'>{t('重排')}</TonalChip> : null}
                    {m.supports_decisions || m.kind === 'decision' ? <TonalChip tone='primary'>{t('决策')}</TonalChip> : null}
                    {m.kind === 'speech' ? <TonalChip tone='primary'>{t('语音')}</TonalChip> : null}
                    {m.kind === 'transcription' ? <TonalChip tone='primary'>{t('转写')}</TonalChip> : null}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }} onClick={e => e.stopPropagation()}>
                    <button
                      type='button'
                      className='fc-btn is-sm is-pill'
                      onClick={async () => {
                        const ok = await copyText(id)
                        store.toast(ok ? t('已复制模型 ID') : t('复制失败'), ok ? 'success' : 'danger')
                      }}
                    >
                      <GlyphIcon name='copy' size={13} />
                      <span>{t('复制')}</span>
                    </button>
                    <button
                      type='button'
                      className='fc-btn is-sm is-pill'
                      onClick={() => store.openSheet({ kind: 'model-fingerprint', model: m, models })}
                    >
                      <GlyphIcon name='shield' size={13} />
                      <span>{t('指纹')}</span>
                    </button>
                    <button
                      type='button'
                      className='fc-btn is-tonal is-sm is-pill'
                      onClick={() => store.openSheet({ kind: 'model-test', model: m })}
                    >
                      <GlyphIcon name='bolt' size={13} />
                      <span>{t('测试')}</span>
                    </button>
                  </div>
                </div>
              </RecordCard>
              </div>
            )
          })}
          {hasMoreModels ? (
            <button
              type='button'
              className='fc-btn is-sm'
              style={{ width: '100%' }}
              onClick={() => setVisibleLimit(n => n + PAGE_SIZE)}
            >
              {t('加载更多（已显示 {shown} / {total}）', { shown: shownModels.length, total: filteredModels.length })}
            </button>
          ) : null}
        </>
      )}
      <PickerSheet
        open={providerPickerOpen}
        title={t('按提供商筛选')}
        searchable
        searchPlaceholder={t('搜索提供商…')}
        options={providerOptions}
        value={providerFilter}
        onSelect={value => {
          setProviderFilter(value)
          setProviderPickerOpen(false)
        }}
        onClose={() => setProviderPickerOpen(false)}
      />
      {selectionMode ? (
        <div className='fc-batch-bar'>
          <div className='fc-batch-bar-inner'>
            <span className='fc-batch-bar-count'>
              {t('已选 {count} 个', { count: selectedModels.length })}
            </span>
            <button
              type='button'
              className='fc-btn is-primary is-sm is-pill'
              disabled={selectedModels.length === 0}
              onClick={() => setBatchOpen(true)}
            >
              {t('批量操作')}
            </button>
          </div>
        </div>
      ) : null}
      {batchOpen ? (
        <ModelsBatchSheet
          models={selectedModels}
          mappings={allMappings}
          globalReasoningLevels={manage?.reasoningLevels || null}
          onClose={() => setBatchOpen(false)}
          onRefresh={() => void loadModels()}
          onDone={() => {
            setBatchOpen(false)
            exitSelection()
            void loadModels()
          }}
        />
      ) : null}
    </CommonScaffold>
  )
}
