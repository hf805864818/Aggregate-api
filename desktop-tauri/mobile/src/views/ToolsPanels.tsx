import { useCallback, useEffect, useMemo, useState } from 'react'
import { t } from '../core/i18n'
import { ApiError } from '../core/client'
import { store } from '../core/store'
import { openExternalUrl } from '../core/servers'
import {
  LONG_QUERY_POLICY_LABEL,
  PROVIDER_KEY_PAGES,
  REASONING_LEVELS,
  emptyImageTarget,
  formatBytes,
  formatTime,
  imageConfigSaveBlocked,
  imageJobDownloadName,
  imageJobImages,
  providerKeyDrafts,
  providerKeysPayload,
  providerReady,
  testFailureText,
  toggleListValue,
  validateMaxResults,
  validateProviderSelection,
  type ImageAccountOption,
  type ImageConfigView,
  type ImageGenerationConfig,
  type ImageJob,
  type ImageJobStorage,
  type ImageModelOption,
  type ImageTarget,
  type LongQueryPolicy,
  type ManageModelOption,
  type ManageProviderOption,
  type ProviderKeyDraft,
  type ProviderSelection,
  type SearchProviderRow,
  type VisionConfig,
  type VisionKeyOption,
} from '../core/tools-data'
import {
  clearImageConfig,
  clearToolProviderKey,
  clearVisionConfig,
  deleteImageJob,
  downloadImageFile,
  fetchImageConfig,
  fetchImageJobs,
  fetchModelsManage,
  fetchProviderSelection,
  fetchToolProviders,
  fetchVisionConfig,
  saveImageConfig,
  saveProviderSelection,
  saveToolProvider,
  saveVisionConfig,
  testToolProvider,
  testVisionConfig,
} from '../core/tools-api'
import { BottomSheet, CommonSwitch, EmptyBlock, TonalChip } from '../ui/components'
import { PickerSheet, PickerTrigger, type PickerOption } from '../ui/pickers'
import { AdminLockCard } from '../ui/admin-lock'
import { useConfirm } from '../ui/confirm-dialog'
import { useCanWrite } from '../ui/useCanWrite'
import { CodeChip, ErrorBox, Field, FieldBlock, NoticeBox, ToolCard } from './ToolsUi'

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isDenied(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 403 || error.status === 401)
}

function pickerOptions(options: Array<{ value: string; label: string }>): PickerOption[] {
  return options.map(option => ({ value: option.value, label: option.label }))
}

/* ─── 网络搜索：上游提供商 ─────────────────────────────────── */

export function WebSearchPanel() {
  const [providers, setProviders] = useState<SearchProviderRow[]>([])
  const [selection, setSelection] = useState<ProviderSelection>({
    search_providers: [],
    fetch_provider: 'tavily',
    max_global_sources: 200,
    long_query_policy: 'truncate',
  })
  const [maxGlobalDraft, setMaxGlobalDraft] = useState('200')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [testing, setTesting] = useState('')
  const [busyProvider, setBusyProvider] = useState('')
  const [editing, setEditing] = useState<SearchProviderRow | null>(null)
  const [picker, setPicker] = useState<'fetch' | 'policy' | null>(null)
  const [denied, setDenied] = useState(false)
  const canWrite = useCanWrite()
  const editable = canWrite && !denied
  const { confirm, dialog: confirmDialog } = useConfirm()

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true)
    setError('')
    try {
      const [providerRows, saved] = await Promise.all([fetchToolProviders(), fetchProviderSelection()])
      setProviders(providerRows || [])
      setSelection({
        ...saved,
        search_providers: saved?.search_providers || [],
        fetch_provider: saved?.fetch_provider || 'tavily',
        max_global_sources: saved?.max_global_sources ?? 200,
        long_query_policy: saved?.long_query_policy || 'truncate',
      })
      setMaxGlobalDraft(String(saved?.max_global_sources ?? 200))
      setDenied(false)
    } catch (failure) {
      if (isDenied(failure)) {
        setDenied(true)
        setError('')
      } else {
        setError(messageOf(failure))
      }
    } finally {
      if (!silent) setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const saveProviders = async () => {
    if (!editable) return
    const checked = validateProviderSelection(selection, maxGlobalDraft)
    if (!checked.ok) {
      setError(checked.error)
      return
    }
    setSaving(true)
    setError('')
    setNotice('')
    try {
      const next = await saveProviderSelection(checked.value)
      setSelection({ ...next, search_providers: next.search_providers || [] })
      setMaxGlobalDraft(String(next.max_global_sources ?? checked.value.max_global_sources ?? 200))
      setNotice(t('能力提供商配置已保存'))
    } catch (failure) {
      setError(messageOf(failure))
    } finally {
      setSaving(false)
    }
  }

  const toggleProvider = async (provider: SearchProviderRow, enabled: boolean) => {
    if (!editable) return
    setBusyProvider(provider.provider)
    setError('')
    try {
      await saveToolProvider(provider.provider, { enabled })
      await load(true)
    } catch (failure) {
      setError(messageOf(failure))
    } finally {
      setBusyProvider('')
    }
  }

  const testProviderRow = async (provider: SearchProviderRow) => {
    if (!editable) return
    setTesting(provider.provider)
    setError('')
    setNotice('')
    try {
      const result = await testToolProvider(provider.provider)
      if (result.success) {
        setNotice(t('连接成功：{count} 条结果，耗时 {duration}ms', { count: result.result_count ?? 0, duration: result.duration_ms ?? 0 }))
      } else {
        setError(testFailureText(result))
      }
    } catch (failure) {
      setError(messageOf(failure))
    } finally {
      try {
        setProviders(await fetchToolProviders())
      } catch {
        // 忽略刷新失败
      }
      setTesting('')
    }
  }

  const clearKey = async (provider: SearchProviderRow) => {
    if (!editable) return
    const ok = await confirm({
      title: t('清除提供商密钥？'),
      message: t('确定清除提供商 {name} 的全部 API Key？清除后该提供商将不可用，直到重新保存新密钥。', {
        name: provider.display_name,
      }),
      confirmLabel: t('清除密钥'),
      danger: true,
    })
    if (!ok) return
    setBusyProvider(provider.provider)
    setError('')
    setNotice('')
    try {
      await clearToolProviderKey(provider.provider)
      setNotice(t('密钥已清除'))
      await load(true)
    } catch (failure) {
      setError(messageOf(failure))
    } finally {
      setBusyProvider('')
    }
  }

  if (loading) {
    return (
      <ToolCard>
        <div style={{ fontSize: 13, color: 'var(--fc-text-secondary)' }}>{t('正在加载工具服务配置…')}</div>
      </ToolCard>
    )
  }
  if (denied) {
    return (
      <ToolCard title={t('上游提供商配置')}>
        <AdminLockCard onLogin={() => store.openAuth()} />
      </ToolCard>
    )
  }

  const selected = new Set(selection.search_providers)
  const readySelected = providers.filter(provider => selected.has(provider.provider) && providerReady(provider))
  const missing = providers.filter(provider => selected.has(provider.provider) && !providerReady(provider))
  const aggregateReady = readySelected.length > 0
  const readyNames = readySelected.map(provider => provider.display_name).join(', ')
  const missingNames = missing.map(provider => provider.display_name).join(', ')
  const fetchOptions = providers.filter(provider => provider.supports_fetch !== false)
  const fetchLabel =
    fetchOptions.find(option => option.provider === selection.fetch_provider)?.display_name || selection.fetch_provider
  const policy = selection.long_query_policy || 'truncate'
  const policyOptions: PickerOption[] = (['truncate', 'skip', 'error'] as LongQueryPolicy[]).map(value => ({
    value,
    label: LONG_QUERY_POLICY_LABEL[value],
  }))

  return (
    <>
      {editable ? null : <AdminLockCard onLogin={() => store.openAuth()} />}
      <ToolCard title={t('上游提供商配置')}>
        <div style={{ fontSize: 12, color: 'var(--fc-text-tertiary)', lineHeight: 1.55 }}>
          {t('配置搜索与抓取所使用的上游提供商。调用方不再传递 provider，运行时始终使用这里保存的设置。')}
        </div>
        <NoticeBox tone='info' message={t('上游提供商配置由各接入协议共享，改动后所有协议同时生效。')} />
        <ErrorBox message={error} />
        <NoticeBox message={notice} />

        <FieldBlock label={t('批量网页搜索提供商')} hint={t('支持多选。每次搜索会并发调用所选提供商并合并重复来源。')}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {providers.map(provider => {
              const active = selected.has(provider.provider)
              return (
                <button
                  key={provider.provider}
                  type='button'
                  className={`fc-btn is-sm is-pill ${active ? 'is-primary' : 'is-tonal'}`}
                  disabled={!editable}
                  onClick={() =>
                    setSelection(current => ({
                      ...current,
                      search_providers: toggleListValue(current.search_providers, provider.provider),
                    }))
                  }
                >
                  {active ? '✓ ' : ''}
                  {provider.display_name}
                </button>
              )
            })}
            {!providers.length ? <span style={{ fontSize: 12, color: 'var(--fc-text-tertiary)' }}>{t('没有可配置的提供商')}</span> : null}
          </div>
        </FieldBlock>

        <FieldBlock label={t('批量网页抓取提供商')} hint={t('仅支持单选，默认为 Tavily。')}>
          <PickerTrigger
            valueLabel={fetchLabel}
            placeholder={t('请选择提供商')}
            disabled={!editable}
            onClick={() => setPicker('fetch')}
            ariaLabel={t('批量网页抓取提供商')}
          />
        </FieldBlock>

        <Field label={t('单次汇总总条数上限')} hint={t('单次调用去重合并后最多保留的来源数（20～1000，默认 200）。')}>
          <input
            className='fc-input'
            type='number'
            min={20}
            max={1000}
            value={maxGlobalDraft}
            disabled={!editable}
            onChange={event => setMaxGlobalDraft(event.currentTarget.value)}
          />
        </Field>

        <FieldBlock label={t('搜索词超长处理')} hint={t('超出提供商字数限制（如 Kiro 200 字、Tavily 400 字、Firecrawl 500 字）时的策略。')}>
          <PickerTrigger
            valueLabel={LONG_QUERY_POLICY_LABEL[policy]}
            disabled={!editable}
            onClick={() => setPicker('policy')}
            ariaLabel={t('搜索词超长处理')}
          />
        </FieldBlock>

        <div>
          <button type='button' className='fc-btn is-primary' disabled={saving || !editable} onClick={() => void saveProviders()}>
            {saving ? t('保存中…') : t('保存能力配置')}
          </button>
        </div>

        {aggregateReady ? (
          <NoticeBox
            message={
              missing.length
                ? t('批量网页搜索可用：将使用 {ready}，暂不可用的 {missing} 会自动跳过。', { ready: readyNames, missing: missingNames })
                : t('批量网页搜索可用：所选来源均已启用并配置完成。')
            }
          />
        ) : (
          <NoticeBox tone='warning' message={t('批量网页搜索不可用：请启用来源并配置密钥或绑定可用账号。')} />
        )}
        <div style={{ fontSize: 12, color: 'var(--fc-text-tertiary)', lineHeight: 1.55 }}>
          {t('已有账号搜索只支持搜索，不支持网页抓取；请求会使用绑定账号的额度与出网设置。')}
        </div>
      </ToolCard>

      {providers.map(provider => {
        const keys = provider.keys || []
        return (
          <ToolCard key={provider.provider}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ fontSize: 14.5, fontWeight: 700 }}>{provider.display_name}</span>
              <span style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                <TonalChip tone={provider.configured ? 'success' : 'neutral'}>
                  {provider.configured ? t('已配置') : t('未配置')}
                </TonalChip>
                <CommonSwitch
                  checked={provider.enabled}
                  disabled={!editable || busyProvider === provider.provider || (provider.available === false && !provider.enabled)}
                  onChange={next => void toggleProvider(provider, next)}
                />
              </span>
            </div>
            <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>
              {provider.enabled ? t('已启用') : t('已停用')}
            </div>
            {provider.auth_type === 'account' ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 12, color: 'var(--fc-text-secondary)' }}>
                <div>
                  {t('已有账号')} · {t('仅搜索')}
                </div>
                <div>
                  {t('搜索账号')}: {provider.account_name || t('未选择账号')}
                </div>
                {provider.unavailable_reason ? <div style={{ color: 'var(--fc-warning)' }}>{provider.unavailable_reason}</div> : null}
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, color: 'var(--fc-text-secondary)' }}>
                {keys.length ? (
                  keys.map(row => (
                    <div key={row.id} style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <CodeChip>{row.key_hint}</CodeChip>
                      {row.search?.status && row.search.status !== 'ready' ? (
                        <TonalChip tone='warning'>{row.search.status}</TonalChip>
                      ) : null}
                    </div>
                  ))
                ) : provider.key_hint ? (
                  <CodeChip>{provider.key_hint}</CodeChip>
                ) : (
                  <span>{t('未配置')}</span>
                )}
              </div>
            )}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
              {provider.supports_max_results && provider.max_results ? (
                <span>{t('单次最多 {count} 条', { count: provider.max_results })}</span>
              ) : provider.supports_max_results === false ? (
                <span>{t('固定返回条数')}</span>
              ) : null}
              {provider.max_query_chars ? <span>{t('每条搜索词最多 {count} 字', { count: provider.max_query_chars })}</span> : null}
              <span>
                {t('更新时间')}: {formatTime(provider.updated_at)}
              </span>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              <button type='button' className='fc-btn is-tonal is-sm is-pill' disabled={!editable} onClick={() => setEditing(provider)}>
                {t('编辑')}
              </button>
              <button
                type='button'
                className='fc-btn is-tonal is-sm is-pill'
                disabled={!editable || !provider.configured || testing === provider.provider}
                onClick={() => void testProviderRow(provider)}
              >
                {testing === provider.provider ? t('测试中…') : t('测试连接')}
              </button>
              {provider.auth_type !== 'account' ? (
                <button
                  type='button'
                  className='fc-btn is-danger is-sm is-pill'
                  disabled={!editable || !provider.configured || busyProvider === provider.provider}
                  onClick={() => void clearKey(provider)}
                >
                  {t('清除密钥')}
                </button>
              ) : null}
            </div>
          </ToolCard>
        )
      })}

      {!providers.length ? <EmptyBlock icon='globe' title={t('没有可配置的提供商')} /> : null}

      <PickerSheet
        open={picker === 'fetch'}
        title={t('批量网页抓取提供商')}
        options={pickerOptions(fetchOptions.map(provider => ({ value: provider.provider, label: provider.display_name })))}
        value={selection.fetch_provider}
        onSelect={value => setSelection(current => ({ ...current, fetch_provider: value }))}
        onClose={() => setPicker(null)}
      />
      <PickerSheet
        open={picker === 'policy'}
        title={t('搜索词超长处理')}
        options={policyOptions}
        value={policy}
        onSelect={value => {
          if (value === 'truncate' || value === 'skip' || value === 'error') {
            setSelection(current => ({ ...current, long_query_policy: value }))
          }
        }}
        onClose={() => setPicker(null)}
      />

      {editing ? (
        <ProviderEditSheet
          provider={providers.find(item => item.provider === editing.provider) || editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null)
            void load(true)
          }}
        />
      ) : null}
      {confirmDialog}
    </>
  )
}

let keyDraftSeed = 1

function ProviderEditSheet({
  provider,
  onClose,
  onSaved,
}: {
  provider: SearchProviderRow
  onClose: () => void
  onSaved: () => void
}) {
  const isAccount = provider.auth_type === 'account'
  const [keyDrafts, setKeyDrafts] = useState<ProviderKeyDraft[]>(() => providerKeyDrafts(provider))
  const [accountId, setAccountId] = useState(provider.account_id || '')
  const [enabled, setEnabled] = useState(provider.enabled)
  const [maxResultsDraft, setMaxResultsDraft] = useState(provider.max_results != null ? String(provider.max_results) : '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [accountPicker, setAccountPicker] = useState(false)

  const accounts = (provider.accounts || []).filter(account => account.enabled)
  const accountLabel =
    accounts.find(account => account.id === accountId)?.name
    || (accountId ? t('已绑定账号不可用，请重新选择') : t('未选择账号'))
  const supportsLimit = provider.supports_max_results !== false && Boolean(provider.max_results_limit)
  const maxLimit = provider.max_results_limit ?? 100
  const maxKeys = provider.max_keys ?? 5
  const accountOptions: PickerOption[] = [
    { value: '__none__', label: t('未选择账号') },
    ...(accountId && !accounts.some(account => account.id === accountId)
      ? [{ value: accountId, label: accountLabel, disabled: true }]
      : []),
    ...accounts.map(account => ({ value: account.id, label: account.name })),
  ]
  const maxResultsHint =
    provider.provider === 'firecrawl'
      ? t('范围 1～{max}（默认 {def}），Firecrawl 按每 10 条结果计费；留空恢复默认。', {
          max: maxLimit,
          def: provider.default_max_results ?? 20,
        })
      : provider.provider === 'querit'
        ? t('范围 1～{max}（默认 {def}），免费套餐最高 10 条，付费套餐可调高；留空恢复默认。', {
            max: maxLimit,
            def: provider.default_max_results ?? 10,
          })
        : t('范围 1～{max}（默认 {def}），外部传 limit 时也会受此上限约束；留空恢复默认。', {
            max: maxLimit,
            def: provider.default_max_results ?? 10,
          })

  const addKeyDraft = () => {
    if (keyDrafts.length >= maxKeys) return
    keyDraftSeed += 1
    setKeyDrafts(current => [...current, { localId: `new-${keyDraftSeed}`, apiKey: '' }])
  }

  const save = async () => {
    if (!isAccount && keyDrafts.some(draft => !draft.id && !draft.apiKey.trim())) {
      setError(t('新密钥不能为空'))
      return
    }
    let nextMaxResults: number | null | undefined
    if (supportsLimit) {
      const checked = validateMaxResults(maxResultsDraft, maxLimit)
      if (!checked.ok) {
        setError(checked.error)
        return
      }
      nextMaxResults = checked.value
    }
    setBusy(true)
    setError('')
    try {
      await saveToolProvider(
        provider.provider,
        isAccount
          ? { account_id: accountId || null, enabled, ...(supportsLimit ? { max_results: nextMaxResults } : {}) }
          : { keys: providerKeysPayload(keyDrafts), enabled, ...(supportsLimit ? { max_results: nextMaxResults } : {}) },
      )
      onSaved()
    } catch (failure) {
      setError(messageOf(failure))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <BottomSheet
        open
        title={t('编辑提供商 {name}', { name: provider.display_name })}
        onClose={() => {
          if (!busy) onClose()
        }}
        footer={
          <div style={{ display: 'flex', gap: 8 }}>
            <button type='button' className='fc-btn' style={{ flex: 1 }} disabled={busy} onClick={onClose}>
              {t('取消')}
            </button>
            <button type='button' className='fc-btn is-primary' style={{ flex: 1 }} disabled={busy} onClick={() => void save()}>
              {busy ? t('保存中…') : t('保存')}
            </button>
          </div>
        }
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {isAccount ? (
            <>
              <FieldBlock
                label={t('搜索账号')}
                hint={t('复用「账号」页的登录态，不需要额外填写搜索密钥。账号停用或删除后不会自动换号。')}
              >
                <PickerTrigger valueLabel={accountLabel} onClick={() => setAccountPicker(true)} ariaLabel={t('搜索账号')} />
              </FieldBlock>
              {!accounts.length ? <NoticeBox tone='warning' message={t('没有可绑定的启用账号，请先到「账号」页添加或启用。')} /> : null}
              {provider.available === false && provider.unavailable_reason ? (
                <NoticeBox tone='warning' message={provider.unavailable_reason} />
              ) : null}
            </>
          ) : (
            <FieldBlock label={t('API Key')} hint={t('每家提供商可保存多个密钥，已保存的密钥只回显掩码；新增密钥必须填写。')}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {keyDrafts.map(draft => {
                  const index = keyDrafts.indexOf(draft)
                  return (
                    <div key={draft.localId} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                      <input
                        className='fc-input'
                        style={{ height: 40, fontSize: 13, flex: 1 }}
                        value={draft.apiKey}
                        placeholder={draft.row ? t('已保存（{hint}），留空保持不变', { hint: draft.row.key_hint }) : t('API Key')}
                        onChange={event => {
                          const value = event.currentTarget.value
                          setKeyDrafts(current => current.map((item, i) => (i === index ? { ...item, apiKey: value } : item)))
                        }}
                      />
                      {!draft.id ? (
                        <button
                          type='button'
                          className='fc-btn is-tonal is-sm is-pill'
                          onClick={() => setKeyDrafts(current => current.filter((_, i) => i !== index))}
                        >
                          {t('移除')}
                        </button>
                      ) : null}
                    </div>
                  )
                })}
                {!keyDrafts.length ? <span style={{ fontSize: 12, color: 'var(--fc-text-tertiary)' }}>{t('未配置')}</span> : null}
                {keyDrafts.length < maxKeys ? (
                  <div>
                    <button type='button' className='fc-btn is-tonal is-sm is-pill' onClick={addKeyDraft}>
                      + {t('添加密钥')}
                    </button>
                  </div>
                ) : null}
              </div>
            </FieldBlock>
          )}

          {PROVIDER_KEY_PAGES[provider.provider] ? (
            <div>
              <button
                type='button'
                className='fc-btn is-tonal is-sm is-pill'
                onClick={() => void openExternalUrl(PROVIDER_KEY_PAGES[provider.provider])}
              >
                {t('获取 API Key')}
              </button>
            </div>
          ) : null}

          {supportsLimit ? (
            <Field label={t('单次最多返回条数')} hint={maxResultsHint}>
              <input
                className='fc-input'
                type='number'
                min={1}
                max={maxLimit}
                disabled={busy}
                value={maxResultsDraft}
                placeholder={provider.default_max_results ? t('默认 {count}', { count: provider.default_max_results }) : ''}
                onChange={event => setMaxResultsDraft(event.currentTarget.value)}
              />
            </Field>
          ) : null}

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
            <span style={{ fontSize: 13.5 }}>{t('启用')}</span>
            <CommonSwitch checked={enabled} disabled={isAccount && provider.available === false && !enabled} onChange={setEnabled} />
          </div>
          <ErrorBox message={error} />
        </div>
      </BottomSheet>
      <PickerSheet
        open={accountPicker}
        title={t('搜索账号')}
        options={accountOptions}
        value={accountId || '__none__'}
        searchPlaceholder={t('搜索账号…')}
        onSelect={value => setAccountId(value === '__none__' ? '' : value)}
        onClose={() => setAccountPicker(false)}
      />
    </>
  )
}

/* ─── 视觉分析配置 ─────────────────────────────────────────── */

export function VisionPanel() {
  const [config, setConfig] = useState<VisionConfig | null>(null)
  const [keys, setKeys] = useState<VisionKeyOption[]>([])
  const [providers, setProviders] = useState<ManageProviderOption[]>([])
  const [models, setModels] = useState<ManageModelOption[]>([])
  const [reasoningLevels, setReasoningLevels] = useState<string[]>([...REASONING_LEVELS])
  const [provider, setProvider] = useState('')
  const [model, setModel] = useState('')
  const [reasoning, setReasoning] = useState('')
  const [keyId, setKeyId] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [picker, setPicker] = useState<'provider' | 'model' | 'reasoning' | 'key' | null>(null)
  const [denied, setDenied] = useState(false)
  const canWrite = useCanWrite()
  const editable = canWrite && !denied
  const { confirm, dialog: confirmDialog } = useConfirm()

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true)
    setError('')
    try {
      const [visionResult, manage] = await Promise.all([fetchVisionConfig(), fetchModelsManage()])
      setConfig(visionResult.config || null)
      setKeys(visionResult.keys || [])
      setProviders((manage.providers || []).filter(item => (item.count ?? 0) > 0))
      setModels((manage.models || []).filter(item => item.enabled && item.kind !== 'image'))
      if (manage.reasoningLevels?.length) setReasoningLevels(manage.reasoningLevels)
      const stored = visionResult.config
      setProvider(stored?.provider || '')
      setModel(stored?.upstream_model || '')
      setReasoning(stored?.reasoning || '')
      setKeyId(
        stored?.api_key_id && (visionResult.keys || []).some(key => key.id === stored.api_key_id)
          ? stored.api_key_id
          : (visionResult.keys || [])[0]?.id || '',
      )
      setDenied(false)
    } catch (failure) {
      if (isDenied(failure)) {
        setDenied(true)
        setError('')
      } else {
        setError(messageOf(failure))
      }
    } finally {
      if (!silent) setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const providerOptions = providers.map(item => ({ value: item.provider, label: item.providerLabel || item.provider }))
  const modelOptions = models.filter(item => item.provider === provider).map(item => ({ value: item.id, label: item.id }))
  const keyOptions = keys.map(key => ({ value: key.id, label: `${key.name}（${key.key_prefix}）` }))
  const savedKeyMissing = Boolean(config?.api_key_id) && !keys.some(key => key.id === config?.api_key_id)
  const reasoningOptions: PickerOption[] = [
    { value: '', label: t('不指定') },
    ...reasoningLevels.map(level => ({ value: level, label: level })),
  ]

  const save = async () => {
    if (!editable) return
    if (!provider || !model) {
      setError(t('请选择提供商与上游模型'))
      return
    }
    if (!keyId) {
      setError(t('请选择内部调用 API Key'))
      return
    }
    setSaving(true)
    setError('')
    setNotice('')
    try {
      const saved = await saveVisionConfig({ provider, upstream_model: model, reasoning_effort: reasoning, api_key_id: keyId })
      setConfig(saved)
      setNotice(t('视觉服务配置已保存'))
      await load(true)
    } catch (failure) {
      setError(messageOf(failure))
    } finally {
      setSaving(false)
    }
  }

  const test = async () => {
    if (!editable) return
    setTesting(true)
    setError('')
    setNotice('')
    try {
      const result = await testVisionConfig()
      if (result.success) setNotice(t('视觉链路连通：耗时 {duration}ms', { duration: result.duration_ms ?? 0 }))
      else setError(result.error || t('视觉链路测试失败'))
    } catch (failure) {
      setError(messageOf(failure))
    } finally {
      setTesting(false)
    }
  }

  const clear = async () => {
    if (!editable) return
    const ok = await confirm({
      title: t('清除视觉模型配置？'),
      message: t('确定清除视觉模型配置？清除后调用方会收到“未配置”错误，需要重新选择并保存。'),
      confirmLabel: t('清除配置'),
      danger: true,
    })
    if (!ok) return
    setError('')
    setNotice('')
    try {
      await clearVisionConfig()
      setConfig(null)
      setProvider('')
      setModel('')
      setReasoning('')
      setNotice(t('视觉服务配置已清除'))
    } catch (failure) {
      setError(messageOf(failure))
    }
  }

  if (loading) {
    return (
      <ToolCard>
        <div style={{ fontSize: 13, color: 'var(--fc-text-secondary)' }}>{t('正在加载工具服务配置…')}</div>
      </ToolCard>
    )
  }
  if (denied) {
    return (
      <ToolCard title={t('视觉模型配置')}>
        <AdminLockCard onLogin={() => store.openAuth()} />
      </ToolCard>
    )
  }

  return (
    <>
      {editable ? null : <AdminLockCard onLogin={() => store.openAuth()} />}
      <ToolCard
        title={t('视觉模型配置')}
        actions={
          <>
            <button
              type='button'
              className='fc-btn is-tonal is-sm is-pill'
              disabled={!editable || !config?.configured || testing}
              onClick={() => void test()}
            >
              {testing ? t('测试中…') : t('测试连接')}
            </button>
            {config?.configured ? (
              <button type='button' className='fc-btn is-danger is-sm is-pill' disabled={saving || !editable} onClick={() => void clear()}>
                {t('清除配置')}
              </button>
            ) : null}
          </>
        }
      >
        <div style={{ fontSize: 12, color: 'var(--fc-text-tertiary)', lineHeight: 1.55 }}>
          {t('选择处理图片的上游提供商与模型。调用时会用内部 Key 经本站网关请求该模型，协议转换、重试与故障转移全部复用网关。')}
        </div>
        {!config?.configured ? (
          <NoticeBox tone='warning' message={t('尚未配置视觉模型，配置前调用方会收到“未配置”错误。')} />
        ) : config.key_available === false ? (
          <ErrorBox message={t('已配置的 API Key 已失效（被删除或禁用），请重新选择并保存。')} />
        ) : (
          <NoticeBox
            message={t('当前模型：{provider} / {model}', {
              provider: config.provider_label || config.provider,
              model: config.upstream_model,
            })}
          />
        )}
        <ErrorBox message={error} />
        <NoticeBox message={notice} />
        {!providers.length ? (
          <NoticeBox
            tone='warning'
            message={t('还没有可用的提供商，请先在「账号」页添加账号并在「模型管理」页确认有已启用的模型。')}
          />
        ) : null}

        <FieldBlock label={t('上游提供商')} hint={t('仅显示已启用且至少有一个可用模型的提供商。')}>
          <PickerTrigger
            valueLabel={providerOptions.find(option => option.value === provider)?.label || ''}
            placeholder={t('请选择提供商')}
            disabled={!editable}
            onClick={() => setPicker('provider')}
            ariaLabel={t('上游提供商')}
          />
        </FieldBlock>
        <FieldBlock label={t('上游模型')} hint={t('仅显示该提供商下已启用的模型。')}>
          <PickerTrigger
            valueLabel={model}
            placeholder={provider ? t('请选择模型') : t('请先选择提供商')}
            disabled={!editable || !provider}
            onClick={() => setPicker('model')}
            ariaLabel={t('上游模型')}
          />
        </FieldBlock>
        <FieldBlock label={t('思考等级')} hint={t('可选。留空时不传，由模型映射的「思考覆盖」决定。')}>
          <PickerTrigger
            valueLabel={reasoning || t('不指定')}
            disabled={!editable}
            onClick={() => setPicker('reasoning')}
            ariaLabel={t('思考等级')}
          />
        </FieldBlock>
        <FieldBlock
          label={t('内部调用 API Key')}
          hint={t('内部请求本站网关时使用的网关 Key；额度、限流与请求日志记在该 Key 上。')}
        >
          <PickerTrigger
            valueLabel={
              savedKeyMissing && keyId === config?.api_key_id
                ? `${config?.api_key_name || config?.api_key_id}（${t('已失效')}）`
                : keyOptions.find(option => option.value === keyId)?.label || ''
            }
            placeholder={t('请选择 API Key')}
            disabled={!editable}
            onClick={() => setPicker('key')}
            ariaLabel={t('内部调用 API Key')}
          />
        </FieldBlock>
        <div>
          <button type='button' className='fc-btn is-primary' disabled={saving || !editable} onClick={() => void save()}>
            {saving ? t('保存中…') : t('保存')}
          </button>
        </div>
      </ToolCard>

      <PickerSheet
        open={picker === 'provider'}
        title={t('上游提供商')}
        options={pickerOptions(providerOptions)}
        value={provider}
        searchPlaceholder={t('搜索提供商')}
        onSelect={value => {
          setProvider(value)
          setModel('')
        }}
        onClose={() => setPicker(null)}
      />
      <PickerSheet
        open={picker === 'model'}
        title={t('上游模型')}
        options={pickerOptions(modelOptions)}
        value={model}
        searchPlaceholder={t('搜索模型')}
        onSelect={setModel}
        onClose={() => setPicker(null)}
      />
      <PickerSheet
        open={picker === 'reasoning'}
        title={t('思考等级')}
        options={reasoningOptions}
        value={reasoning}
        onSelect={setReasoning}
        onClose={() => setPicker(null)}
      />
      <PickerSheet
        open={picker === 'key'}
        title={t('内部调用 API Key')}
        options={[
          ...(savedKeyMissing
            ? [
                {
                  value: config?.api_key_id || '',
                  label: `${config?.api_key_name || config?.api_key_id}（${t('已失效')}）`,
                  disabled: true,
                },
              ]
            : []),
          ...pickerOptions(keyOptions),
        ]}
        value={keyId}
        onSelect={setKeyId}
        onClose={() => setPicker(null)}
      />
      {confirmDialog}
    </>
  )
}

/* ─── 图片生成配置与任务 ───────────────────────────────────── */

function jobStatusLabel(status?: string): string {
  switch (status) {
    case 'running':
      return t('生成中')
    case 'succeeded':
      return t('已完成')
    case 'failed':
      return t('生成失败')
    case 'expired':
      return t('已过期')
    case 'uncertain':
      return t('结果不确定')
    default:
      return status || '-'
  }
}

function jobStatusTone(status?: string): 'neutral' | 'primary' | 'success' | 'warning' | 'danger' {
  if (status === 'succeeded') return 'success'
  if (status === 'running') return 'primary'
  if (status === 'failed' || status === 'expired') return 'danger'
  if (status === 'uncertain') return 'warning'
  return 'neutral'
}

function saveBlobFile(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

type ImagePickerState = { target: 'generation' | 'editing'; field: 'provider' | 'model' | 'account' } | null

function ImageTargetFields({
  target,
  editingMode,
  view,
  disabled,
  onChange,
  onPick,
}: {
  target: ImageTarget
  editingMode: boolean
  view: ImageConfigView
  disabled: boolean
  onChange: (target: ImageTarget) => void
  onPick: (target: 'generation' | 'editing', field: 'provider' | 'model' | 'account') => void
}) {
  const supported = view.models.filter(model => (editingMode ? model.editing : model.generation))
  const providers = [...new Map(supported.map(model => [model.provider, model.provider_label || model.provider])).entries()]
  const models = supported.filter(model => model.provider === target.provider)
  const accounts = view.accounts.filter(account => account.provider === target.provider && account.enabled)
  const accountLabel =
    accounts.find(account => account.id === target.account_id)?.name
    || (target.account_id ? t('已绑定的账号不可用，请重新选择') : t('自动选择账号'))
  const targetKey: 'generation' | 'editing' = editingMode ? 'editing' : 'generation'
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <FieldBlock label={t('上游提供商')}>
        <PickerTrigger
          valueLabel={providers.find(([id]) => id === target.provider)?.[1] || target.provider || ''}
          placeholder={t('请选择提供商')}
          disabled={disabled}
          onClick={() => onPick(targetKey, 'provider')}
          ariaLabel={t('上游提供商')}
        />
      </FieldBlock>
      <FieldBlock label={editingMode ? t('编辑模型') : t('生图模型')}>
        <PickerTrigger
          valueLabel={target.model}
          placeholder={t('请选择模型')}
          disabled={disabled || !target.provider}
          onClick={() => onPick(targetKey, 'model')}
          ariaLabel={editingMode ? t('编辑模型') : t('生图模型')}
        />
      </FieldBlock>
      <FieldBlock label={t('生图账号')}>
        <PickerTrigger
          valueLabel={accountLabel}
          disabled={disabled || !target.provider}
          onClick={() => onPick(targetKey, 'account')}
          ariaLabel={t('生图账号')}
        />
      </FieldBlock>
    </div>
  )
}

export function ImageGenerationPanel() {
  const [view, setView] = useState<ImageConfigView | null>(null)
  const [draft, setDraft] = useState<ImageGenerationConfig | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [picker, setPicker] = useState<ImagePickerState>(null)
  const [jobs, setJobs] = useState<ImageJob[]>([])
  const [storage, setStorage] = useState<ImageJobStorage | null>(null)
  const [jobsLoading, setJobsLoading] = useState(true)
  const [jobsError, setJobsError] = useState('')
  const [busyJob, setBusyJob] = useState('')
  const [denied, setDenied] = useState(false)
  const canWrite = useCanWrite()
  const editable = canWrite && !denied
  const { confirm, dialog: confirmDialog } = useConfirm()

  const loadConfig = useCallback(async () => {
    setError('')
    const result = await fetchImageConfig()
    setView(result)
    setDraft(result.config || result.defaults)
    setDenied(false)
  }, [])

  const loadJobs = useCallback(async () => {
    setJobsLoading(true)
    setJobsError('')
    try {
      const result = await fetchImageJobs()
      setJobs(result.jobs || [])
      setStorage(result.storage || null)
    } catch (failure) {
      if (isDenied(failure)) {
        setDenied(true)
        setJobsError('')
      } else {
        setJobsError(messageOf(failure))
      }
    } finally {
      setJobsLoading(false)
    }
  }, [])

  useEffect(() => {
    let alive = true
    setLoading(true)
    loadConfig()
      .catch(failure => {
        if (alive) {
          if (isDenied(failure)) {
            setDenied(true)
            setError('')
          } else {
            setError(messageOf(failure))
          }
        }
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    void loadJobs()
    return () => {
      alive = false
    }
  }, [loadConfig, loadJobs])

  const save = async () => {
    if (!draft || imageConfigSaveBlocked(draft) || !editable) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const next = await saveImageConfig(draft)
      setView(next)
      setDraft(next.config || next.defaults)
      setNotice(t('图片生成配置已保存'))
    } catch (failure) {
      setError(messageOf(failure))
    } finally {
      setBusy(false)
    }
  }

  const clearConfig = async () => {
    if (!editable) return
    const ok = await confirm({
      title: t('清除图片生成配置？'),
      message: t('确定清除图片生成配置？清除后需重新选择生图模型。'),
      confirmLabel: t('清除配置'),
      danger: true,
    })
    if (!ok) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await clearImageConfig()
      await loadConfig()
      setNotice(t('图片生成配置已清除'))
    } catch (failure) {
      setError(messageOf(failure))
    } finally {
      setBusy(false)
    }
  }

  const check = async () => {
    if (!editable) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await loadConfig()
      await loadJobs()
      setNotice(t('已检查保存的配置，未发起生图；账号实际额度与上游可用性以调用结果为准。'))
    } catch (failure) {
      setError(messageOf(failure))
    } finally {
      setBusy(false)
    }
  }

  const setNumber = (key: 'max_images' | 'max_concurrency' | 'retention_hours' | 'storage_mb', value: string) => {
    setDraft(current => (current ? { ...current, [key]: Number(value) } : current))
  }

  const download = async (imageId: string, filename: string) => {
    setError('')
    try {
      const blob = await downloadImageFile(imageId)
      saveBlobFile(blob, filename)
    } catch (failure) {
      setError(messageOf(failure))
    }
  }

  const removeJob = async (jobId: string) => {
    if (!editable) return
    const ok = await confirm({
      title: t('删除生成任务？'),
      message: t('确定删除该生成任务及其结果文件？'),
      confirmLabel: t('删除'),
      danger: true,
    })
    if (!ok) return
    setBusyJob(jobId)
    setError('')
    try {
      await deleteImageJob(jobId)
      store.toast(t('已删除'), 'success')
      await loadJobs()
    } catch (failure) {
      setError(messageOf(failure))
    } finally {
      setBusyJob('')
    }
  }

  const pickerData = useMemo(() => {
    if (!view || !draft || !picker) return null
    const target = picker.target === 'editing' ? draft.editing : draft.generation
    if (!target) return null
    const editingMode = picker.target === 'editing'
    const supported = view.models.filter(model => (editingMode ? model.editing : model.generation))
    if (picker.field === 'provider') {
      const entries = [...new Map(supported.map(model => [model.provider, model.provider_label || model.provider])).entries()]
      return {
        title: t('上游提供商'),
        value: target.provider,
        options: entries.map(([value, label]) => ({ value, label })),
      }
    }
    if (picker.field === 'model') {
      return {
        title: editingMode ? t('编辑模型') : t('生图模型'),
        value: target.model,
        options: supported.filter(model => model.provider === target.provider).map(model => ({ value: model.id, label: model.id })),
      }
    }
    const accounts = view.accounts.filter(account => account.provider === target.provider && account.enabled)
    const options: PickerOption[] = [
      { value: '__auto__', label: t('自动选择账号') },
      ...(target.account_id && !accounts.some(account => account.id === target.account_id)
        ? [{ value: target.account_id, label: t('已绑定的账号不可用，请重新选择'), disabled: true }]
        : []),
      ...accounts.map(account => ({ value: account.id, label: account.name })),
    ]
    return { title: t('生图账号'), value: target.account_id || '__auto__', options }
  }, [view, draft, picker])

  const applyPick = (value: string) => {
    if (!picker) return
    const editingMode = picker.target === 'editing'
    setDraft(current => {
      if (!current) return current
      if (picker.target === 'editing') {
        const target: ImageTarget = current.editing || emptyImageTarget()
        if (picker.field === 'provider') return { ...current, editing: { provider: value, model: '', account_id: '' } }
        if (picker.field === 'model') return { ...current, editing: { ...target, model: value } }
        return { ...current, editing: { ...target, account_id: value === '__auto__' ? '' : value } }
      }
      if (picker.field === 'provider') return { ...current, generation: { provider: value, model: '', account_id: '' } }
      if (picker.field === 'model') return { ...current, generation: { ...current.generation, model: value } }
      return { ...current, generation: { ...current.generation, account_id: value === '__auto__' ? '' : value } }
    })
    if (editingMode && picker.field === 'provider') {
      // 切换提供商后模型、账号都已清空
    }
    setPicker(null)
  }

  if (loading) {
    return (
      <ToolCard>
        <div style={{ fontSize: 13, color: 'var(--fc-text-secondary)' }}>{t('正在加载工具服务配置…')}</div>
      </ToolCard>
    )
  }
  if (denied) {
    return (
      <ToolCard title={t('图片生成配置')}>
        <AdminLockCard onLogin={() => store.openAuth()} />
      </ToolCard>
    )
  }

  return (
    <>
      {editable ? null : <AdminLockCard onLogin={() => store.openAuth()} />}
      <ToolCard
        title={t('图片生成配置')}
        actions={
          <>
            <button type='button' className='fc-btn is-tonal is-sm is-pill' disabled={busy || !editable} onClick={() => void check()}>
              {t('检查配置')}
            </button>
            {view?.config ? (
              <button type='button' className='fc-btn is-danger is-sm is-pill' disabled={busy || !editable} onClick={() => void clearConfig()}>
                {t('清除配置')}
              </button>
            ) : null}
          </>
        }
      >
        <div style={{ fontSize: 12, color: 'var(--fc-text-tertiary)', lineHeight: 1.55 }}>
          {t('复用已有账号生图，不改变 Agent 的对话模型。实际调用遵守接入 Key 的模型和提供商权限。')}
        </div>
        {!view?.config ? <NoticeBox tone='warning' message={t('尚未配置图片生成，请先选择可用的生图模型并保存。')} /> : null}
        {view?.generation_error ? <NoticeBox tone='warning' message={view.generation_error} /> : null}
        {view?.editing_error ? <NoticeBox tone='warning' message={view.editing_error} /> : null}
        <ErrorBox message={error} />
        <NoticeBox message={notice} />

        {draft && view ? (
          <>
            <div style={{ fontSize: 12.5, fontWeight: 600 }}>{t('生成图片')}</div>
            <ImageTargetFields
              target={draft.generation}
              editingMode={false}
              view={view}
              disabled={busy || !editable}
              onChange={generation => setDraft(current => (current ? { ...current, generation } : current))}
              onPick={(target, field) => setPicker({ target, field })}
            />
            <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.5 }}>
              {t('自动选择仅在所选提供商内遵守现有路由；固定账号仍受停用、冷却与额度限制，不会自动换号。')}
            </div>
            {!view.models.some(model => model.generation) ? (
              <NoticeBox tone='warning' message={t('没有可用的生图模型，请先添加账号、启用对应插件并更新模型目录。')} />
            ) : null}

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
              <span style={{ fontSize: 13, fontWeight: 600 }}>{t('参考图编辑')}</span>
              <CommonSwitch
                checked={Boolean(draft.editing)}
                disabled={busy || !editable}
                onChange={checked =>
                  setDraft(current => (current ? { ...current, editing: checked ? emptyImageTarget() : null } : current))
                }
              />
            </div>
            {draft.editing ? (
              <ImageTargetFields
                target={draft.editing}
                editingMode
                view={view}
                disabled={busy || !editable}
                onChange={editing => setDraft(current => (current ? { ...current, editing } : current))}
                onPick={(target, field) => setPicker({ target, field })}
              />
            ) : null}
            <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.5 }}>
              {t('编辑可使用不同模型；未配置可用编辑模型时，不向 Agent 提供编辑工具。')}
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 10 }}>
              <Field label={t('单次图片上限')}>
                <input
                  className='fc-input'
                  type='number'
                  min={1}
                  max={10}
                  value={draft.max_images}
                  disabled={busy || !editable}
                  onChange={event => setNumber('max_images', event.currentTarget.value)}
                />
              </Field>
              <Field label={t('最大生成并发')}>
                <input
                  className='fc-input'
                  type='number'
                  min={1}
                  max={8}
                  value={draft.max_concurrency}
                  disabled={busy || !editable}
                  onChange={event => setNumber('max_concurrency', event.currentTarget.value)}
                />
              </Field>
              <Field label={t('结果保留（小时）')}>
                <input
                  className='fc-input'
                  type='number'
                  min={1}
                  max={168}
                  value={draft.retention_hours}
                  disabled={busy || !editable}
                  onChange={event => setNumber('retention_hours', event.currentTarget.value)}
                />
              </Field>
              <Field label={t('存储上限（MiB）')}>
                <input
                  className='fc-input'
                  type='number'
                  min={64}
                  max={4096}
                  value={draft.storage_mb}
                  disabled={busy || !editable}
                  onChange={event => setNumber('storage_mb', event.currentTarget.value)}
                />
              </Field>
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.5 }}>
              {t('默认只生成一张。空间不足时先拒绝请求，不消耗生图额度；只清理过期结果，已保存到本机目录的文件不受影响。')}
            </div>
            <div>
              <button
                type='button'
                className='fc-btn is-primary'
                disabled={busy || !editable || imageConfigSaveBlocked(draft)}
                onClick={() => void save()}
              >
                {busy ? t('保存中…') : t('保存')}
              </button>
            </div>
          </>
        ) : null}
      </ToolCard>

      <ToolCard
        title={t('生成任务')}
        actions={
          <button type='button' className='fc-btn is-tonal is-sm is-pill' disabled={jobsLoading} onClick={() => void loadJobs()}>
            {t('刷新')}
          </button>
        }
      >
        <ErrorBox message={jobsError} />
        {jobsLoading ? (
          <div style={{ fontSize: 12.5, color: 'var(--fc-text-tertiary)' }}>{t('正在加载生成任务…')}</div>
        ) : jobs.length ? (
          jobs.map(job => {
            const jobId = String(job.job_id || '')
            const images = imageJobImages(job)
            return (
              <div key={jobId || job.request_id || Math.random()} style={{ borderRadius: 12, background: 'var(--fc-inset)', padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <TonalChip tone={jobStatusTone(job.status)}>{jobStatusLabel(job.status)}</TonalChip>
                  {job.operation ? <TonalChip>{job.operation}</TonalChip> : null}
                  <span style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>{job.model || job.provider || ''}</span>
                  <span style={{ marginLeft: 'auto', fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>{formatTime(job.created_at)}</span>
                </div>
                {typeof job.prompt === 'string' && job.prompt ? (
                  <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', lineHeight: 1.5 }}>{job.prompt}</div>
                ) : null}
                {job.error ? <ErrorBox message={String(job.error)} /> : null}
                {jobId ? (
                  <div style={{ fontSize: 11, color: 'var(--fc-text-tertiary)', wordBreak: 'break-all' }}>
                    {jobId}
                  </div>
                ) : null}
                {images.length ? (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {images.map(image => {
                      const imageId = String(image.id || '')
                      if (!imageId) return null
                      return (
                        <button
                          key={imageId}
                          type='button'
                          className='fc-btn is-tonal is-sm is-pill'
                          onClick={() => void download(imageId, imageJobDownloadName(image))}
                        >
                          {t('下载')} · {imageId.slice(0, 8)}
                        </button>
                      )
                    })}
                  </div>
                ) : null}
                {jobId ? (
                  <div>
                    <button
                      type='button'
                      className='fc-btn is-danger is-sm is-pill'
                      disabled={busyJob === jobId || !editable}
                      onClick={() => void removeJob(jobId)}
                    >
                      {t('删除任务')}
                    </button>
                  </div>
                ) : null}
              </div>
            )
          })
        ) : (
          <div style={{ fontSize: 12.5, color: 'var(--fc-text-tertiary)' }}>{t('暂无生成任务')}</div>
        )}
        {storage ? (
          <div style={{ fontSize: 11, color: 'var(--fc-text-tertiary)', wordBreak: 'break-all' }}>
            {t('存储占用')}: {formatBytes(Number((storage as { total_bytes?: unknown }).total_bytes) || undefined)}
          </div>
        ) : null}
      </ToolCard>

      <PickerSheet
        open={Boolean(pickerData)}
        title={pickerData?.title || ''}
        options={pickerData?.options || []}
        value={pickerData?.value || ''}
        onSelect={applyPick}
        onClose={() => setPicker(null)}
      />
      {confirmDialog}
    </>
  )
}
