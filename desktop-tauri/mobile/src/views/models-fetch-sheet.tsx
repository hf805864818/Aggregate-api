import { useEffect, useMemo, useState } from 'react'
import {
  fetchAccounts,
  fetchCustomProviders,
  fetchManageModels,
  refreshModelsCatalog,
  saveCustomProviderModels,
  type Account,
  type CustomProviderRecord,
  type ManageView,
  type ModelsRefreshItem,
} from '../core/api'
import { fetchCustomProviderModels } from '../core/models-api'
import {
  accountDisplayName,
  buildFetchRows,
  buildProviderRail,
  customProviderDraft,
  customProviderSavePayload,
  diffCustomProviderModels,
  filterCustomDiffRows,
  fetchSummary,
  importCustomModels,
  managedModelsOfProvider,
  mergeFetchResults,
  removeCustomModels,
  selectSourceAccountId,
  type FetchStatusFilter,
} from '../core/models-catalog'
import { formatRelativeTime, providerDisplayName, syncProviderLabels } from '../core/format'
import { t } from '../core/i18n'
import { store } from '../core/store'
import {
  BottomSheet,
  CommonCard,
  ConnectedButtonGroup,
  EmptyBlock,
  RecordCard,
  SearchField,
  SectionHeader,
  TonalChip,
} from '../ui/components'
import { GlyphIcon, ProviderAvatar } from '../ui/icons'
import { PickerSheet, PickerTrigger, type PickerOption } from '../ui/pickers'

const SOURCE_KEY = 'agent2api.mobile.modelsFetchSource.v1'

function loadSavedSources(): Record<string, string> {
  try {
    const parsed = JSON.parse(localStorage.getItem(SOURCE_KEY) || '{}')
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: Record<string, string> = {}
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === 'string' && value) out[key] = value
    }
    return out
  } catch {
    return {}
  }
}

function saveSavedSources(next: Record<string, string>): void {
  try {
    localStorage.setItem(SOURCE_KEY, JSON.stringify(next))
  } catch {
    /* ignore */
  }
}

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export function ModelsFetchSheet({
  providerId,
  customProviderId,
  onClose,
}: {
  providerId?: string
  customProviderId?: string
  onClose: () => void
}) {
  const [tab, setTab] = useState<'builtin' | 'custom'>(customProviderId ? 'custom' : 'builtin')
  const [manage, setManage] = useState<ManageView | null>(null)
  const [accounts, setAccounts] = useState<Account[]>([])
  const [customProviders, setCustomProviders] = useState<CustomProviderRecord[]>([])
  const [loading, setLoading] = useState(true)
  const [results, setResults] = useState<ModelsRefreshItem[]>([])
  const [savedSource, setSavedSource] = useState<Record<string, string>>(loadSavedSources)
  const [keyword, setKeyword] = useState('')
  const [statusFilter, setStatusFilter] = useState<FetchStatusFilter>('all')
  const [busyRow, setBusyRow] = useState('')
  const [busyAll, setBusyAll] = useState(false)
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const [sourcePickerFor, setSourcePickerFor] = useState<string | null>(null)

  const [selectedCustomId, setSelectedCustomId] = useState(customProviderId || '')
  const [customKeyword, setCustomKeyword] = useState('')
  const [customTab, setCustomTab] = useState<'all' | 'unadded' | 'added' | 'stale'>('all')
  const [customUpstream, setCustomUpstream] = useState<string[]>([])
  const [customFetched, setCustomFetched] = useState(false)
  const [customPicked, setCustomPicked] = useState<Set<string>>(new Set())
  const [customBusy, setCustomBusy] = useState<'fetch' | 'import' | 'clean' | null>(null)
  const [customError, setCustomError] = useState('')
  const [cleanConfirm, setCleanConfirm] = useState(false)
  const [customPickerOpen, setCustomPickerOpen] = useState(false)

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
      syncProviderLabels([
        ...(manageRes.providers || []),
        ...customs.map(cp => ({ provider: cp.id, providerLabel: cp.name || cp.id })),
      ])
      if (customProviderId) setSelectedCustomId(customProviderId)
      else if (!selectedCustomId || !customs.some(cp => cp.id === selectedCustomId)) {
        setSelectedCustomId(customs[0]?.id || '')
      }
      const list = Array.isArray(accountsRes?.accounts) ? accountsRes.accounts : []
      setAccounts(list)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void loadAll()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (customProviderId) {
      setTab('custom')
      setSelectedCustomId(customProviderId)
    }
  }, [customProviderId])

  useEffect(() => {
    setCustomUpstream([])
    setCustomFetched(false)
    setCustomPicked(new Set())
    setCustomError('')
    setCleanConfirm(false)
    setCustomTab('all')
  }, [selectedCustomId])

  const refreshCustomList = async () => {
    try {
      const res = await fetchCustomProviders()
      const customs = Array.isArray(res?.providers) ? res.providers : []
      setCustomProviders(customs)
    } catch {
      /* ignore */
    }
  }

  const providerList = useMemo(
    () => buildProviderRail(manage?.providers || [], customProviders, manage?.models || []),
    [manage, customProviders],
  )

  const fetchRows = useMemo(
    () => buildFetchRows(manage?.providers || [], results, { keyword, filter: statusFilter }),
    [manage?.providers, results, keyword, statusFilter],
  )
  const orderedRows = useMemo(() => {
    if (!providerId) return fetchRows
    return [...fetchRows.filter(row => row.provider === providerId), ...fetchRows.filter(row => row.provider !== providerId)]
  }, [fetchRows, providerId])
  const summary = useMemo(() => fetchSummary(fetchRows), [fetchRows])

  const labelOf = (id: string) => {
    const meta = (manage?.providers || []).find(item => item.provider === id)
    return meta?.providerLabel || providerDisplayName(id)
  }

  const runFetch = async (ids: string[]) => {
    if (!ids.length || busyAll || busyRow) return
    const single = ids.length === 1
    if (single) setBusyRow(ids[0])
    else {
      setBusyAll(true)
      setProgress({ done: 0, total: ids.length })
    }
    let fetched = 0
    let success = 0
    let failed = 0
    try {
      for (let index = 0; index < ids.length; index++) {
        const id = ids[index]
        if (!single) {
          setBusyRow(id)
          setProgress({ done: index, total: ids.length })
        }
        try {
          const { selected } = selectSourceAccountId(accounts, id, savedSource[id])
          const res = await refreshModelsCatalog({
            accounts: selected ? { [id]: selected } : {},
            providers: [id],
          })
          const items = Array.isArray(res?.results) ? res.results : []
          const item = items.find(entry => entry.provider === id)
          if (!item) {
            throw new Error(t('网关未返回逐家模型目录刷新结果'))
          }
          setResults(prev => mergeFetchResults(prev, [item]))
          fetched++
          if (item.status === 'refreshed') success++
          else if (item.status === 'failed') failed++
          if (Number(res?.refreshed) > 0 && item.status !== 'refreshed') {
            // 服务端汇总口径优先，但不重复累加同一家
          }
        } catch (err) {
          failed++
          const message = errText(err)
          setResults(prev => mergeFetchResults(prev, [{
            provider: id,
            providerLabel: labelOf(id),
            status: 'failed',
            message,
            count: 0,
          }]))
        }
      }
      if (fetched > 0) {
        if (failed > 0) store.toast(t('获取完成：成功 {ok}，失败 {fail}', { ok: success, fail: failed }), failed === fetched ? 'danger' : 'info')
        else store.toast(t('已获取 {n} 家模型目录', { n: success || fetched }), 'success')
        void store.refresh(true)
        void loadAll()
      }
    } finally {
      setBusyRow('')
      setBusyAll(false)
      setProgress(null)
    }
  }

  const fetchAll = () => {
    const ids = providerList.builtin.map(item => item.id).filter(Boolean)
    void runFetch(ids)
  }

  const openSourcePicker = (id: string) => setSourcePickerFor(id)
  const sourceOptionsFor = (id: string): PickerOption[] => {
    const { accounts: list } = selectSourceAccountId(accounts, id, savedSource[id])
    return list.map(account => ({
      value: String(account.id),
      label: accountDisplayName(account) || String(account.id),
      subtitle: account.email && account.email !== accountDisplayName(account) ? account.email : undefined,
    }))
  }

  const selectedCustom = customProviders.find(cp => cp.id === selectedCustomId) || null
  const customManaged = useMemo(() => managedModelsOfProvider(selectedCustom), [selectedCustom])
  const customDiff = useMemo(
    () => diffCustomProviderModels(customFetched ? customUpstream : [], customManaged),
    [customFetched, customUpstream, customManaged],
  )
  const customRows = useMemo(
    () => filterCustomDiffRows(customDiff.rows, customTab, customKeyword),
    [customDiff.rows, customTab, customKeyword],
  )
  const customModelOptions: PickerOption[] = customProviders
    .filter((cp): cp is CustomProviderRecord & { id: string } => Boolean(cp.id))
    .map(cp => ({
      value: cp.id,
      label: cp.name || cp.id,
      subtitle: cp.baseUrl || cp.id,
      badge: String(Array.isArray(cp.models) ? cp.models.length : 0),
    }))

  const customFetch = async () => {
    if (!selectedCustomId || customBusy) return
    setCustomBusy('fetch')
    setCustomError('')
    try {
      const res = await fetchCustomProviderModels(selectedCustomId)
      const ids = Array.isArray(res?.models) ? res.models.map(value => String(value ?? '').trim()).filter(Boolean) : []
      const normalized = ids.filter((id, index) => ids.findIndex(item => item.toLowerCase() === id.toLowerCase()) === index)
      const diff = diffCustomProviderModels(normalized, customManaged)
      setCustomUpstream(normalized)
      setCustomFetched(true)
      setCustomPicked(new Set(diff.unadded))
      setCustomTab('all')
      setCleanConfirm(false)
    } catch (err) {
      setCustomError(errText(err))
    } finally {
      setCustomBusy(null)
    }
  }

  const toggleCustomPick = (id: string) => {
    if (customBusy) return
    setCustomPicked(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const selectAllUnadded = () => setCustomPicked(new Set(customDiff.unadded))

  const importPicked = async () => {
    if (!selectedCustom || !selectedCustomId || customBusy || !customPicked.size) return
    setCustomBusy('import')
    setCustomError('')
    try {
      const draft = customProviderDraft(selectedCustom)
      const values = [...customPicked]
      let result: ReturnType<typeof importCustomModels>
      try {
        result = importCustomModels(draft, values)
      } catch (err) {
        const message = errText(err)
        if (message.startsWith('model_binding_conflict:')) {
          const id = message.slice('model_binding_conflict:'.length)
          throw new Error(t('模型 ID「{id}」在该提供商已有启用绑定，请先关闭它再添加', { id }))
        }
        throw err
      }
      const res = await saveCustomProviderModels(customProviderSavePayload(selectedCustomId, result.draft))
      if (res?.provider) {
        setCustomProviders(prev => prev.map(cp => (cp.id === selectedCustomId ? res.provider! : cp)))
      } else {
        await refreshCustomList()
      }
      store.toast(t('已导入 {added} 个模型（{skipped} 个已存在跳过）', {
        added: result.added,
        skipped: result.skipped,
      }), 'success')
      setCustomPicked(new Set())
      setCustomTab('all')
      void store.refresh(true)
    } catch (err) {
      const message = errText(err)
      setCustomError(message)
      store.toast(t('导入失败：{message}', { message }), 'danger')
    } finally {
      setCustomBusy(null)
    }
  }

  const cleanStale = async () => {
    if (!selectedCustom || !selectedCustomId || customBusy || !customDiff.stale.length) return
    setCustomBusy('clean')
    setCustomError('')
    try {
      const draft = customProviderDraft(selectedCustom)
      const result = removeCustomModels(draft, customDiff.stale.map(item => item.id))
      const res = await saveCustomProviderModels(customProviderSavePayload(selectedCustomId, result.draft))
      if (res?.provider) {
        setCustomProviders(prev => prev.map(cp => (cp.id === selectedCustomId ? res.provider! : cp)))
      } else {
        await refreshCustomList()
      }
      setCleanConfirm(false)
      store.toast(
        result.removedMappings > 0
          ? t('已清理 {count} 个失效模型（同时移除 {mappings} 条关联映射）', { count: result.removed, mappings: result.removedMappings })
          : t('已清理 {count} 个失效模型', { count: result.removed }),
        'success',
      )
      void store.refresh(true)
    } catch (err) {
      const message = errText(err)
      setCustomError(message)
      store.toast(t('清理失败：{message}', { message }), 'danger')
    } finally {
      setCustomBusy(null)
    }
  }

  const sourcePickerAccounts = sourcePickerFor ? selectSourceAccountId(accounts, sourcePickerFor, savedSource[sourcePickerFor]).accounts : []

  return (
    <BottomSheet open title={t('获取模型')} onClose={onClose}>
      <ConnectedButtonGroup
        options={[
          { id: 'builtin', label: t('内置提供商') },
          { id: 'custom', label: t('自定义提供商') },
        ]}
        value={tab}
        onChange={setTab}
      />

      {tab === 'builtin' ? (
        <>
          <CommonCard>
            <SearchField value={keyword} onChange={setKeyword} placeholder={t('搜索提供商名称或 ID…')} inSheet />
            <ConnectedButtonGroup
              options={[
                { id: 'all', label: t('全部') },
                { id: 'unfetched', label: t('未获取') },
                { id: 'fetched', label: t('已获取') },
                { id: 'failed', label: t('失败') },
              ]}
              value={statusFilter}
              onChange={value => setStatusFilter(value as FetchStatusFilter)}
            />
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>
                {progress
                  ? t('正在逐家获取（{done}/{total}）…', { done: progress.done, total: progress.total })
                  : t('共 {total} 家 · 已获取 {done} · 失败 {failed}', {
                      total: summary.total,
                      done: summary.done,
                      failed: summary.failed,
                    })}
              </span>
              <button
                type='button'
                className='fc-btn is-primary is-sm is-pill'
                disabled={loading || busyAll || Boolean(busyRow) || providerList.builtin.length === 0}
                onClick={fetchAll}
              >
                <GlyphIcon name='refresh' size={14} />
                <span>{busyAll ? t('获取中…') : results.length ? t('重新获取全部') : t('获取全部')}</span>
              </button>
            </div>
          </CommonCard>

          {loading && !manage ? (
            <EmptyBlock icon='refresh' title={t('正在加载提供商…')} />
          ) : orderedRows.length === 0 ? (
            <EmptyBlock
              icon='cube'
              title={keyword.trim() ? t('没有匹配的提供商') : t('当前筛选条件下没有提供商')}
              description={providerList.builtin.length === 0 ? t('请先添加账号，再回到这里获取模型目录') : undefined}
            />
          ) : (
            orderedRows.map(row => {
              const selected = selectSourceAccountId(accounts, row.provider, savedSource[row.provider], row.item?.accountId)
              const hasAccounts = selected.accounts.length > 0
              const busy = busyRow === row.provider || busyAll
              const resultMessage = row.item?.message || ''
              const isFailed = row.state === 'failed'
              return (
                <RecordCard key={row.provider}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <ProviderAvatar provider={row.provider} label={row.label} size={32} />
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontSize: 13.5, fontWeight: 700 }}>
                        {providerDisplayName(row.provider, row.label)}
                      </div>
                      <div style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)' }}>
                        {row.item?.status === 'skipped'
                          ? t('跳过')
                          : row.state === 'failed'
                            ? t('失败')
                            : row.state === 'fetched'
                              ? t('已获取')
                              : t('未获取')}
                        {row.item?.count ? ` · ${t('{n} 个模型', { n: row.item.count })}` : ''}
                        {row.refreshedAt ? ` · ${formatRelativeTime(row.refreshedAt)}` : ''}
                      </div>
                    </div>
                    <TonalChip tone={row.state === 'failed' ? 'danger' : row.state === 'fetched' ? 'success' : 'warning'}>
                      {row.state === 'failed' ? t('失败') : row.state === 'fetched' ? t('已获取') : t('未获取')}
                    </TonalChip>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    {hasAccounts ? (
                      <button
                        type='button'
                        className='fc-btn is-sm is-pill'
                        style={{ maxWidth: '100%' }}
                        disabled={busy}
                        onClick={() => openSourcePicker(row.provider)}
                      >
                        <GlyphIcon name='accounts' size={13} />
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {t('模型来源')}：{accountDisplayName(selected.accounts.find(account => String(account.id) === selected.selected)) || selected.selected}
                        </span>
                      </button>
                    ) : (
                      <span style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
                        {t('模型来源')}：{t('默认登录态')}
                      </span>
                    )}
                    <button
                      type='button'
                      className='fc-btn is-tonal is-sm is-pill'
                      disabled={busy}
                      onClick={() => void runFetch([row.provider])}
                    >
                      <GlyphIcon name={busyRow === row.provider ? 'refresh' : 'arrow-down'} size={13} />
                      <span>{busyRow === row.provider ? t('获取中…') : row.item ? t('重新获取') : t('获取')}</span>
                    </button>
                  </div>

                  {resultMessage ? (
                    <div
                      className='fc-inner-block'
                      style={{
                        fontSize: 12,
                        color: isFailed ? 'var(--fc-danger)' : 'var(--fc-text-secondary)',
                        wordBreak: 'break-word',
                      }}
                    >
                      {resultMessage}
                    </div>
                  ) : null}
                </RecordCard>
              )
            })
          )}
        </>
      ) : (
        <>
          {customProviders.length === 0 ? (
            <EmptyBlock
              icon='cube'
              title={t('还没有自定义提供商')}
              description={t('请先到「管理提供商」新建一个自定义提供商')}
              action={
                <button
                  type='button'
                  className='fc-btn is-primary is-sm is-pill'
                  onClick={() => store.openSheet({ kind: 'models-providers', focus: 'create' })}
                >
                  <GlyphIcon name='plus' size={14} />
                  <span>{t('新建自定义提供商')}</span>
                </button>
              }
            />
          ) : (
            <>
              <CommonCard>
                <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--fc-text-secondary)' }}>
                  {t('选择自定义提供商')}
                </span>
                <PickerTrigger
                  valueLabel={selectedCustom ? (selectedCustom.name || selectedCustom.id) : t('请选择')}
                  disabled={Boolean(customBusy)}
                  onClick={() => setCustomPickerOpen(true)}
                  ariaLabel={t('选择自定义提供商')}
                />
                {selectedCustom?.baseUrl ? (
                  <div className='fc-mono' style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)', wordBreak: 'break-all' }}>
                    {selectedCustom.baseUrl}
                  </div>
                ) : null}
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button
                    type='button'
                    className='fc-btn is-primary is-sm is-pill'
                    disabled={Boolean(customBusy) || !selectedCustomId}
                    onClick={() => void customFetch()}
                  >
                    <GlyphIcon name='refresh' size={14} />
                    <span>{customBusy === 'fetch' ? t('获取中…') : customFetched ? t('重新获取') : t('获取模型')}</span>
                  </button>
                  <button
                    type='button'
                    className='fc-btn is-sm is-pill'
                    disabled={Boolean(customBusy) || !customFetched || customDiff.unadded.length === 0}
                    onClick={selectAllUnadded}
                  >
                    {t('全选未添加')}
                  </button>
                  <button
                    type='button'
                    className='fc-btn is-sm is-pill'
                    disabled={Boolean(customBusy) || customPicked.size === 0}
                    onClick={() => setCustomPicked(new Set())}
                  >
                    {t('清空选择')}
                  </button>
                </div>
                {customError ? (
                  <div className='fc-inner-block' style={{ color: 'var(--fc-danger)', fontSize: 12.5, wordBreak: 'break-word' }}>
                    {customError}
                  </div>
                ) : null}
              </CommonCard>

              <CommonCard>
                <SearchField
                  value={customKeyword}
                  onChange={setCustomKeyword}
                  placeholder={t('搜索模型 ID…')}
                  inSheet
                />
                {!customFetched ? (
                  <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)' }}>
                    {t('尚未获取 · 本地清单已有 {n} 个模型', { n: customManaged.length })}
                  </div>
                ) : (
                  <>
                    <ConnectedButtonGroup
                      options={[
                        { id: 'all', label: `${t('全部')} (${customDiff.rows.length})` },
                        { id: 'unadded', label: `${t('未添加')} (${customDiff.unadded.length})` },
                        { id: 'stale', label: `${t('已失效')} (${customDiff.stale.length})` },
                        { id: 'added', label: `${t('已添加')} (${customDiff.added.length})` },
                      ]}
                      value={customTab}
                      onChange={value => setCustomTab(value as 'all' | 'unadded' | 'added' | 'stale')}
                    />
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                      <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>
                        {customDiff.unadded.length > 0
                          ? t('已选 {picked} / {total}', { picked: customPicked.size, total: customDiff.unadded.length })
                          : t('上游共 {n} 个模型', { n: customDiff.upstream.length })}
                      </span>
                      {customDiff.stale.length > 0 ? (
                        <button
                          type='button'
                          className='fc-btn is-danger is-sm is-pill'
                          disabled={Boolean(customBusy)}
                          onClick={() => setCleanConfirm(true)}
                        >
                          <GlyphIcon name='trash' size={13} />
                          <span>{t('一键清理失效 ({n})', { n: customDiff.stale.length })}</span>
                        </button>
                      ) : null}
                    </div>
                  </>
                )}
              </CommonCard>

              {cleanConfirm ? (
                <CommonCard>
                  <div style={{ fontSize: 13, fontWeight: 700 }}>{t('确认清理失效模型？')}</div>
                  <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)', lineHeight: 1.55 }}>
                    {t('将清理 {n} 个上游已下架的模型（{ids}），并连带移除指向它们的关联映射。此操作不可撤销。', {
                      n: customDiff.stale.length,
                      ids: customDiff.stale.slice(0, 5).map(item => item.id).join('、') + (customDiff.stale.length > 5 ? '…' : ''),
                    })}
                  </div>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button
                      type='button'
                      className='fc-btn is-sm'
                      style={{ flex: 1 }}
                      disabled={Boolean(customBusy)}
                      onClick={() => setCleanConfirm(false)}
                    >
                      {t('取消')}
                    </button>
                    <button
                      type='button'
                      className='fc-btn is-danger is-sm'
                      style={{ flex: 1 }}
                      disabled={Boolean(customBusy)}
                      onClick={() => void cleanStale()}
                    >
                      {customBusy === 'clean' ? t('清理中…') : t('确认清理失效模型')}
                    </button>
                  </div>
                </CommonCard>
              ) : null}

              {customFetched ? (
                customRows.length === 0 ? (
                  <EmptyBlock
                    icon='search'
                    title={t('当前分组下没有模型')}
                    description={customDiff.upstream.length === 0 ? t('上游未返回任何模型，暂未标记本地模型失效') : undefined}
                  />
                ) : (
                  customRows.map(row => {
                    if (row.kind === 'unadded') {
                      const picked = customPicked.has(row.id)
                      return (
                        <RecordCard key={`u-${row.id}`}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                            <button
                              type='button'
                              aria-label={t('选择模型 {id}', { id: row.id })}
                              disabled={Boolean(customBusy)}
                              onClick={() => toggleCustomPick(row.id)}
                              style={{
                                width: 22,
                                height: 22,
                                borderRadius: 6,
                                border: picked ? '1px solid var(--fc-primary)' : '1px solid var(--fc-border)',
                                background: picked ? 'var(--fc-primary)' : 'transparent',
                                color: '#fff',
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                cursor: 'pointer',
                                flexShrink: 0,
                              }}
                            >
                              {picked ? <GlyphIcon name='check' size={13} /> : null}
                            </button>
                            <span className='fc-mono' style={{ fontSize: 12.5, fontWeight: 600, wordBreak: 'break-all', flex: 1 }}>
                              {row.id}
                            </span>
                            <TonalChip>{t('未添加')}</TonalChip>
                          </div>
                        </RecordCard>
                      )
                    }
                    if (row.kind === 'stale') {
                      return (
                        <RecordCard key={`s-${row.id}`}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                            <span className='fc-mono' style={{ fontSize: 12.5, fontWeight: 600, wordBreak: 'break-all', flex: 1, opacity: 0.8 }}>
                              {row.id}
                            </span>
                            <TonalChip tone='danger'>{t('已失效')}</TonalChip>
                          </div>
                          {row.local.aliases.length > 0 ? (
                            <div style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)' }}>
                              {t('关联别名')}：{row.local.aliases.join(', ')}
                            </div>
                          ) : null}
                        </RecordCard>
                      )
                    }
                    return (
                      <RecordCard key={`a-${row.id}`}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                          <span className='fc-mono' style={{ fontSize: 12.5, fontWeight: 600, wordBreak: 'break-all', flex: 1 }}>
                            {row.id}
                          </span>
                          <TonalChip tone='success'>{t('已添加')}</TonalChip>
                        </div>
                      </RecordCard>
                    )
                  })
                )
              ) : null}

              {customFetched ? (
                <button
                  type='button'
                  className='fc-btn is-primary'
                  style={{ width: '100%' }}
                  disabled={Boolean(customBusy) || customPicked.size === 0}
                  onClick={() => void importPicked()}
                >
                  <GlyphIcon name='plus' size={15} />
                  <span>
                    {customBusy === 'import'
                      ? t('导入中…')
                      : customPicked.size
                        ? t('导入选中的 {n} 个模型', { n: customPicked.size })
                        : t('导入')}
                  </span>
                </button>
              ) : null}
            </>
          )}
        </>
      )}

      <PickerSheet
        open={Boolean(sourcePickerFor)}
        title={t('选择模型来源账号')}
        searchable
        searchPlaceholder={t('搜索账号…')}
        options={sourcePickerFor ? sourceOptionsFor(sourcePickerFor) : []}
        value={sourcePickerFor ? selectSourceAccountId(accounts, sourcePickerFor, savedSource[sourcePickerFor]).selected : ''}
        onSelect={value => {
          if (!sourcePickerFor) return
          const next = { ...savedSource, [sourcePickerFor]: value }
          setSavedSource(next)
          saveSavedSources(next)
          setSourcePickerFor(null)
        }}
        onClose={() => setSourcePickerFor(null)}
      />

      <PickerSheet
        open={customPickerOpen}
        title={t('选择自定义提供商')}
        options={customModelOptions}
        value={selectedCustomId}
        onSelect={value => {
          setSelectedCustomId(value)
          setCustomPickerOpen(false)
        }}
        onClose={() => setCustomPickerOpen(false)}
      />

      {sourcePickerFor && sourcePickerAccounts.length === 0 ? null : null}
      <SectionHeader title={tab === 'builtin' ? t('逐家获取结果会显示在对应提供商行内') : t('差异对比与导入')} />
    </BottomSheet>
  )
}
