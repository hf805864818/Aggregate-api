import { useEffect, useState } from 'react'
import {
  addCustomProviderAccount,
  createCustomProvider,
  fetchCustomProviders,
  type CustomProviderRecord,
} from '../core/api'
import {
  buildAddAccountSettingsPayload,
  customProviderUserAgentEditable,
  initialAddAccountSettingsDraft,
  type AddAccountSettingsDraft,
} from '../core/accounts-settings'
import {
  initialProxyDraft,
  readProxyDraft,
  type ProxyDraft,
} from '../core/accounts-proxy'
import {
  detectTrailingEndpoint,
  previewCustomEndpointUrl,
} from '../core/custom-provider-advanced'
import { t } from '../core/i18n'
import {
  CUSTOM_PROTOCOL_OPTIONS,
  PRESET_PROVIDER_TEMPLATES,
  type PresetProviderTemplate,
} from '../core/preset-providers'
import { store } from '../core/store'
import { CommonCard, CommonSwitch, SegmentedControl } from '../ui/components'
import { PickerSheet, PickerTrigger, type PickerOption } from '../ui/pickers'
import {
  formatExtraBodyDraft,
  headersRecordToRows,
  MAX_CUSTOM_HEADERS,
  MAX_HEADER_NAME_CHARS,
  MAX_HEADER_VALUE_CHARS,
  normalizeExtraBodyMode,
  parseExtraBodyDraft,
  parseHeaderRows,
  type CustomHeaderRow,
  type ExtraBodyMode,
} from '../../../ui-shared/custom-provider-payload'
import {
  AddAccountSettingsPanel,
  balanceQueryValuesOf,
} from './accounts-add-settings'
import { proxyErrorText } from './accounts-proxy-form'

type CustomFormMode = 'preset' | 'custom'

export function AddCustomProviderForm({
  mode,
  onSuccess,
}: {
  mode: CustomFormMode
  onSuccess: () => void
}) {
  const [selectedPresetKey, setSelectedPresetKey] = useState<string>(PRESET_PROVIDER_TEMPLATES[0]?.key || 'openai')
  const [existingProviders, setExistingProviders] = useState<CustomProviderRecord[]>([])
  const [targetExistingId, setTargetExistingId] = useState<string>('')
  const [name, setName] = useState('')
  const [protocol, setProtocol] = useState('chat_completions')
  const [baseUrl, setBaseUrl] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [noAuth, setNoAuth] = useState(false)
  const [accountRemark, setAccountRemark] = useState('')
  const [busy, setBusy] = useState(false)
  const [presetPickerOpen, setPresetPickerOpen] = useState(false)
  const [protocolPickerOpen, setProtocolPickerOpen] = useState(false)
  const [existingPickerOpen, setExistingPickerOpen] = useState(false)
  const [providerHeaders, setProviderHeaders] = useState<CustomHeaderRow[]>([])
  const [providerExtraBodyText, setProviderExtraBodyText] = useState('')
  const [providerExtraBodyMode, setProviderExtraBodyMode] = useState<ExtraBodyMode>('default')
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [settingsDraft, setSettingsDraft] = useState<AddAccountSettingsDraft>(() => initialAddAccountSettingsDraft())
  const [proxyDraft, setProxyDraft] = useState<ProxyDraft>(() => initialProxyDraft())
  const [balanceQueryValues, setBalanceQueryValues] = useState<Record<string, string>>({})

  const currentPreset: PresetProviderTemplate | undefined =
    mode === 'preset' ? PRESET_PROVIDER_TEMPLATES.find(p => p.key === selectedPresetKey) : undefined

  useEffect(() => {
    if (mode === 'custom') {
      fetchCustomProviders()
        .then(res => setExistingProviders(Array.isArray(res?.providers) ? res.providers : []))
        .catch(() => setExistingProviders([]))
    }
  }, [mode])

  useEffect(() => {
    if (mode === 'preset' && currentPreset) {
      setTargetExistingId('')
      setName(currentPreset.baseUrl || currentPreset.keepName ? currentPreset.name : '')
      setProtocol(currentPreset.protocol || 'chat_completions')
      setBaseUrl(currentPreset.baseUrl || '')
      setNoAuth(Boolean(currentPreset.account?.noAuth))
      setApiKey('')
      setAccountRemark('')
    } else if (mode === 'custom') {
      setTargetExistingId('')
      setName('')
      setProtocol('chat_completions')
      setBaseUrl('')
      setNoAuth(false)
      setApiKey('')
      setAccountRemark('')
    }
    setProviderHeaders(headersRecordToRows(currentPreset?.quirks?.headers))
    setProviderExtraBodyText('')
    setProviderExtraBodyMode('default')
    setAdvancedOpen(false)
    setSettingsDraft(initialAddAccountSettingsDraft())
    setProxyDraft(initialProxyDraft())
    setBalanceQueryValues({})
  }, [mode, selectedPresetKey, currentPreset])

  useEffect(() => {
    setSettingsDraft(initialAddAccountSettingsDraft())
    setProxyDraft(initialProxyDraft())
    setBalanceQueryValues({})
  }, [targetExistingId])

  const presetOptions: PickerOption[] = PRESET_PROVIDER_TEMPLATES.map(p => ({
    value: p.key,
    label: p.name,
    subtitle: [p.baseUrl || t('自建站点'), ...(p.aliases || [])].filter(Boolean).join(' · '),
  }))

  const protocolOptions: PickerOption[] = CUSTOM_PROTOCOL_OPTIONS.map(p => ({
    value: p.value,
    label: p.label,
  }))

  const existingOptions: PickerOption[] = [
    { value: '', label: t('新建自建 API 提供商'), subtitle: t('创建新的自定义 API 端点与首个账号') },
    ...existingProviders
      .filter((cp): cp is CustomProviderRecord & { id: string } => Boolean(cp.id))
      .map(cp => ({
        value: cp.id,
        label: cp.name || cp.id,
        subtitle: cp.baseUrl || cp.id,
      })),
  ]

  const isAddingToExisting = mode === 'custom' && Boolean(targetExistingId)
  const selectedExisting = existingProviders.find(cp => cp.id === targetExistingId)
  const protocolLabel =
    CUSTOM_PROTOCOL_OPTIONS.find(p => p.value === protocol)?.label || protocol
  const effectiveScheme = isAddingToExisting
    ? String(selectedExisting?.balanceScheme || '')
    : String(currentPreset?.balance?.scheme || '')
  const uaEditable = isAddingToExisting
    ? customProviderUserAgentEditable(selectedExisting)
    : customProviderUserAgentEditable({
      presetKey: currentPreset?.key,
      clientEmulation: currentPreset?.clientEmulation,
      baseUrl,
      headers: currentPreset?.quirks?.headers,
    })
  const endpointPreview = isAddingToExisting
    ? ''
    : previewCustomEndpointUrl(baseUrl, protocol, currentPreset?.quirks?.urlSuffix)
  const strippedBase = isAddingToExisting ? null : detectTrailingEndpoint(baseUrl, protocol)
  const advancedConfigured =
    providerHeaders.some(row => row.key.trim() || row.value.trim()) || Boolean(providerExtraBodyText.trim())

  const handleSubmit = async () => {
    if (busy) return
    const trimmedKey = apiKey.trim()
    if (!noAuth && !trimmedKey) {
      store.toast(t('请填写 API Key，或开启「该上游无需鉴权」'), 'danger')
      return
    }
    const parsedProxy = readProxyDraft(proxyDraft)
    if (!parsedProxy.ok) {
      store.toast(proxyErrorText(parsedProxy.error), 'danger')
      return
    }
    let headers: Record<string, string> = {}
    let extraBody: Record<string, unknown> = {}
    if (!isAddingToExisting) {
      const headersResult = parseHeaderRows(providerHeaders, t)
      if ('error' in headersResult) {
        store.toast(headersResult.error, 'danger')
        return
      }
      headers = headersResult.headers
      const bodyResult = parseExtraBodyDraft(providerExtraBodyText, t)
      if ('error' in bodyResult) {
        store.toast(bodyResult.error, 'danger')
        return
      }
      extraBody = bodyResult.extraBody
    }
    const built = buildAddAccountSettingsPayload(settingsDraft, {
      uaEditable,
      supportsUsage: Boolean(effectiveScheme),
      proxy: parsedProxy.value,
      balanceQuery: balanceQueryValuesOf(effectiveScheme, balanceQueryValues),
    })
    if (built.error) {
      store.toast(t(built.error, { max: 300, min: 30 }), 'danger')
      return
    }
    setBusy(true)
    try {
      if (isAddingToExisting) {
        await addCustomProviderAccount({
          provider: targetExistingId,
          name: accountRemark.trim() || undefined,
          apiKey: noAuth ? '' : trimmedKey,
          noAuth,
          ...built.payload,
        })
        store.toast(t('已添加到「{name}」', { name: selectedExisting?.name || targetExistingId }), 'success')
      } else {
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
        await createCustomProvider({
          name: trimmedName,
          protocol,
          baseUrl: trimmedBase,
          apiKey: noAuth ? '' : trimmedKey,
          noAuth,
          ...(currentPreset?.key ? { presetKey: currentPreset.key } : {}),
          ...(currentPreset?.quirks?.urlSuffix ? { urlSuffix: currentPreset.quirks.urlSuffix } : {}),
          ...(Object.keys(headers).length ? { headers } : {}),
          ...(Object.keys(extraBody).length ? { extraBody, extraBodyMode: providerExtraBodyMode } : {}),
          ...(currentPreset?.quirks?.anthropicToolType
            ? { anthropicToolType: currentPreset.quirks.anthropicToolType }
            : {}),
          ...(currentPreset?.clientEmulation ? { clientEmulation: currentPreset.clientEmulation } : {}),
          ...(currentPreset?.balance?.scheme ? { balanceScheme: currentPreset.balance.scheme } : {}),
          ...built.payload,
        })
        store.toast(t('已创建「{name}」并添加账号', { name: trimmedName }), 'success')
      }
      void store.refresh(true)
      onSuccess()
    } catch (err) {
      store.toast(err instanceof Error ? err.message : t('保存失败'), 'danger')
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      {mode === 'preset' ? (
        <CommonCard>
          <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--fc-text-secondary)' }}>
            {t('选择 API 模板')}
          </div>
          <PickerTrigger
            valueLabel={currentPreset?.name || t('选择模板')}
            disabled={busy}
            onClick={() => setPresetPickerOpen(true)}
            ariaLabel={t('选择 API 模板')}
          />
          {currentPreset?.hint ? (
            <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', lineHeight: 1.5 }}>
              {currentPreset.hint}
            </div>
          ) : null}
        </CommonCard>
      ) : existingProviders.length > 0 ? (
        <CommonCard>
          <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--fc-text-secondary)' }}>
            {t('添加方式')}
          </div>
          <PickerTrigger
            valueLabel={
              isAddingToExisting
                ? `${t('添加到已建 API')}：${selectedExisting?.name || targetExistingId}`
                : t('新建自建 API 提供商')
            }
            disabled={busy}
            onClick={() => setExistingPickerOpen(true)}
            ariaLabel={t('选择添加方式')}
          />
        </CommonCard>
      ) : null}

      <CommonCard>
        {isAddingToExisting ? (
          <>
            <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)', lineHeight: 1.5 }}>
              {selectedExisting?.baseUrl ? `${t('接口地址')}：${selectedExisting.baseUrl}` : null}
            </div>
            <input
              type='text'
              className='fc-input'
              value={accountRemark}
              onChange={e => setAccountRemark(e.target.value)}
              placeholder={t('账号备注名称（选填）')}
            />
          </>
        ) : (
          <>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <label style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--fc-text-secondary)' }}>
                {t('提供商名称')}
              </label>
              <input
                type='text'
                className='fc-input'
                value={name}
                onChange={e => setName(e.target.value)}
                placeholder={currentPreset ? currentPreset.name : t('例如：我的中转站')}
              />
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <label style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--fc-text-secondary)' }}>
                {t('接口协议')}
              </label>
              <PickerTrigger
                valueLabel={protocolLabel}
                disabled={busy}
                onClick={() => setProtocolPickerOpen(true)}
                ariaLabel={t('选择接口协议')}
              />
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <label style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--fc-text-secondary)' }}>
                Base URL
              </label>
              <input
                type='url'
                className='fc-input fc-mono'
                value={baseUrl}
                onChange={e => setBaseUrl(e.target.value)}
                placeholder={
                  currentPreset?.placeholder
                  || (protocol === 'anthropic'
                    ? 'https://api.anthropic.com'
                    : protocol === 'gemini'
                      ? 'https://generativelanguage.googleapis.com'
                      : 'https://api.example.com/v1')
                }
              />
            </div>
            {strippedBase !== null ? (
              <div
                className='fc-inner-block'
                style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11.5, color: 'var(--fc-warning)' }}
              >
                <span style={{ flex: 1, lineHeight: 1.45 }}>
                  {t('检测到 Base URL 末尾已包含具体请求路径，下面预览会重复拼接。')}
                </span>
                <button
                  type='button'
                  className='fc-btn is-sm is-pill'
                  onClick={() => setBaseUrl(strippedBase)}
                >
                  {t('去除末尾路径')}
                </button>
              </div>
            ) : null}
            <div
              className='fc-inner-block'
              style={{ display: 'flex', flexDirection: 'column', gap: 4 }}
            >
              <span style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>{t('完整请求地址预览')}</span>
              {endpointPreview ? (
                <code style={{ fontSize: 11.5, wordBreak: 'break-all', color: 'var(--fc-primary)' }}>
                  {endpointPreview}
                </code>
              ) : (
                <span style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
                  {t('填写 Base URL 后将在这里实时预览最终请求端点')}
                </span>
              )}
            </div>
          </>
        )}

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <label style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--fc-text-secondary)' }}>
            API Key
          </label>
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
        </div>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            paddingTop: 2,
          }}
        >
          <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)' }}>
            {t('该上游无需鉴权')}
          </div>
          <CommonSwitch
            checked={noAuth}
            onChange={next => {
              setNoAuth(next)
              if (next) setApiKey('')
            }}
          />
        </div>

        {!isAddingToExisting ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <button
              type='button'
              onClick={() => setAdvancedOpen(open => !open)}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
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
              <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                <span style={{ fontSize: 13, fontWeight: 700 }}>{t('高级请求配置')}</span>
                <span style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)' }}>
                  {t('自定义请求头与请求体')} · {advancedConfigured ? t('已配置') : t('可选')}
                </span>
              </span>
              <span style={{ fontSize: 12, color: 'var(--fc-primary)', fontWeight: 600 }}>
                {advancedOpen ? t('收起') : t('展开')}
              </span>
            </button>
            {advancedOpen ? (
              <>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)', fontWeight: 600 }}>
                      {t('自定义请求头')}
                    </span>
                    <button
                      type='button'
                      className='fc-btn is-sm is-pill'
                      disabled={busy || providerHeaders.length >= MAX_CUSTOM_HEADERS}
                      onClick={() => setProviderHeaders(rows => [...rows, { key: '', value: '' }])}
                    >
                      {t('+ 添加请求头')}
                    </button>
                  </div>
                  {providerHeaders.length === 0 ? (
                    <div className='fc-inner-block' style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
                      {t('未配置；需要时可添加静态 HTTP 请求头，最多 {max} 条。', { max: MAX_CUSTOM_HEADERS })}
                    </div>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      {providerHeaders.map((row, idx) => (
                        <div key={idx} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                          <input
                            type='text'
                            className='fc-input fc-mono'
                            style={{ flex: 1, minWidth: 0 }}
                            maxLength={MAX_HEADER_NAME_CHARS}
                            placeholder={t('Header 名称，如 X-Tenant-Id')}
                            value={row.key}
                            onChange={e =>
                              setProviderHeaders(list =>
                                list.map((item, i) => (i === idx ? { ...item, key: e.target.value } : item)),
                              )
                            }
                          />
                          <input
                            type='text'
                            className='fc-input fc-mono'
                            style={{ flex: 1.2, minWidth: 0 }}
                            maxLength={MAX_HEADER_VALUE_CHARS}
                            placeholder={t('Header 值')}
                            value={row.value}
                            onChange={e =>
                              setProviderHeaders(list =>
                                list.map((item, i) => (i === idx ? { ...item, value: e.target.value } : item)),
                              )
                            }
                          />
                          <button
                            type='button'
                            className='fc-btn is-sm'
                            aria-label={t('移除请求头')}
                            onClick={() => setProviderHeaders(list => list.filter((_, i) => i !== idx))}
                          >
                            ×
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)', fontWeight: 600 }}>
                    {t('自定义请求体（JSON）')}
                  </span>
                  <SegmentedControl<ExtraBodyMode>
                    inCard
                    options={[
                      { id: 'default', label: t('缺省补充') },
                      { id: 'override', label: t('强制覆盖') },
                    ]}
                    value={providerExtraBodyMode}
                    onChange={setProviderExtraBodyMode}
                  />
                  <textarea
                    className='fc-input fc-mono'
                    rows={4}
                    spellCheck={false}
                    style={{ height: 'auto', minHeight: 84, padding: '8px 10px', lineHeight: 1.45, resize: 'vertical' }}
                    placeholder={'{\n  "safety_identifier": "usr_9f81c2a0"\n}'}
                    value={providerExtraBodyText}
                    onChange={e => setProviderExtraBodyText(e.target.value)}
                  />
                  <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.45 }}>
                    {providerExtraBodyMode === 'override'
                      ? t('合并到发往上游的请求体顶层并强制覆盖同名字段；不支持修改 model、stream 或内部字段。')
                      : t('仅在客户端未传入对应顶层字段（或为 null）时注入，保留客户端显式参数；不支持修改 model、stream 或内部字段。')}
                  </div>
                </div>
              </>
            ) : null}
          </div>
        ) : null}

        <button
          type='button'
          className='fc-btn is-primary is-full'
          disabled={busy}
          onClick={() => void handleSubmit()}
        >
          {busy
            ? t('保存中…')
            : isAddingToExisting
              ? t('添加账号')
              : t('创建提供商并添加账号')}
        </button>
      </CommonCard>

      <AddAccountSettingsPanel
        draft={settingsDraft}
        onChange={setSettingsDraft}
        proxyDraft={proxyDraft}
        onProxyDraftChange={setProxyDraft}
        uaEditable={uaEditable}
        provider={isAddingToExisting ? targetExistingId : ''}
        supportsUsage={Boolean(effectiveScheme)}
        balanceScheme={effectiveScheme || undefined}
        balanceQueryValues={balanceQueryValues}
        onBalanceQueryValuesChange={setBalanceQueryValues}
      />

      <PickerSheet
        open={presetPickerOpen}
        title={t('选择 API 模板')}
        searchable
        searchPlaceholder={t('搜索模板名称或地址')}
        options={presetOptions}
        value={selectedPresetKey}
        onSelect={key => {
          setSelectedPresetKey(key)
          setPresetPickerOpen(false)
        }}
        onClose={() => setPresetPickerOpen(false)}
      />

      <PickerSheet
        open={protocolPickerOpen}
        title={t('选择接口协议')}
        options={protocolOptions}
        value={protocol}
        onSelect={v => {
          setProtocol(v)
          setProtocolPickerOpen(false)
        }}
        onClose={() => setProtocolPickerOpen(false)}
      />

      <PickerSheet
        open={existingPickerOpen}
        title={t('选择添加方式')}
        searchable={existingOptions.length > 8}
        options={existingOptions}
        value={targetExistingId}
        onSelect={v => {
          setTargetExistingId(v)
          setExistingPickerOpen(false)
        }}
        onClose={() => setExistingPickerOpen(false)}
      />
    </>
  )
}
