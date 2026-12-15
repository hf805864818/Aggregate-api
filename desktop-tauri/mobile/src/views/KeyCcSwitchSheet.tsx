import { useEffect, useMemo, useState } from 'react'
import { fetchKeys, type GatewayKey, type KeyAccountOption, type KeyRoutingGroupOption } from '../core/api'
import { copyText } from '../core/format'
import { t } from '../core/i18n'
import { store, useStore } from '../core/store'
import {
  CC_SWITCH_APPS,
  buildCcSwitchDeepLink,
  ccSwitchEndpoint,
  collectCcSwitchModels,
  defaultCcSwitchName,
  maskSecret,
  type CcSwitchAppId,
} from '../core/cc-switch'
import { BottomSheet, CommonCard, TonalChip } from '../ui/components'

const EMPTY_MODEL = '__none__'

function scopeSummaryOf(item: GatewayKey): string {
  const parts: string[] = []
  const groups = item.allowedRoutingGroups?.length || 0
  const providers = item.allowedProviders?.length || 0
  const accounts = item.allowedAccounts?.length || 0
  const models = item.allowedModels?.length || 0
  if (groups) parts.push(item.routingGroupListMode === 'deny' ? t('排除 {n} 个路由组', { n: groups }) : t('{n} 个路由组', { n: groups }))
  if (providers) parts.push(item.providerListMode === 'deny' ? t('排除 {n} 家提供商', { n: providers }) : t('{n} 家提供商', { n: providers }))
  if (accounts) parts.push(item.accountListMode === 'deny' ? t('排除 {n} 个账号', { n: accounts }) : t('{n} 个账号', { n: accounts }))
  if (models) parts.push(item.modelListMode === 'deny' ? t('排除 {n} 个模型', { n: models }) : t('{n} 个模型', { n: models }))
  return parts.length ? parts.join(' · ') : t('不限制')
}

export function KeyCcSwitchSheet({ item, onClose }: { item: GatewayKey; onClose: () => void }) {
  const { server } = useStore()
  const base = (server?.base || 'http://127.0.0.1:3065').replace(/\/+$/, '')
  const [appId, setAppId] = useState<CcSwitchAppId>('claude')
  const [name, setName] = useState(() => defaultCcSwitchName(item.name))
  const [endpoint, setEndpoint] = useState(() => ccSwitchEndpoint(base, 'claude'))
  const [endpointDirty, setEndpointDirty] = useState(false)
  const [model, setModel] = useState(EMPTY_MODEL)
  const [sonnetModel, setSonnetModel] = useState(EMPTY_MODEL)
  const [opusModel, setOpusModel] = useState(EMPTY_MODEL)
  const [haikuModel, setHaikuModel] = useState(EMPTY_MODEL)
  const [linkPreviewOpen, setLinkPreviewOpen] = useState(false)
  const [showRawKey, setShowRawKey] = useState(false)
  const [routingGroups, setRoutingGroups] = useState<KeyRoutingGroupOption[]>([])
  const [accounts, setAccounts] = useState<KeyAccountOption[]>([])
  const [modelsByProvider, setModelsByProvider] = useState<Record<string, string[]>>({})

  useEffect(() => {
    fetchKeys()
      .then(res => {
        setRoutingGroups(res.routingGroups || [])
        setAccounts(res.accounts || [])
        setModelsByProvider(res.modelsByProvider || {})
      })
      .catch(() => {})
  }, [])

  useEffect(() => {
    if (!endpointDirty) setEndpoint(ccSwitchEndpoint(base, appId))
  }, [base, appId, endpointDirty])

  const allowedModels = useMemo(
    () => collectCcSwitchModels(item, routingGroups, accounts, modelsByProvider),
    [item, routingGroups, accounts, modelsByProvider],
  )

  const appMeta = CC_SWITCH_APPS.find(entry => entry.id === appId) || CC_SWITCH_APPS[0]
  const rawKey = (item.key || '').trim()
  const resolveModel = (value: string) => (value === EMPTY_MODEL ? undefined : value)

  const deepLinkReal = buildCcSwitchDeepLink({
    app: appId,
    name,
    endpoint,
    apiKey: rawKey,
    model: resolveModel(model),
    sonnetModel: appId === 'claude' ? resolveModel(sonnetModel) : undefined,
    opusModel: appId === 'claude' ? resolveModel(opusModel) : undefined,
    haikuModel: appId === 'claude' ? resolveModel(haikuModel) : undefined,
    maskKey: false,
  })

  const deepLinkPreview = buildCcSwitchDeepLink({
    app: appId,
    name,
    endpoint,
    apiKey: rawKey,
    model: resolveModel(model),
    sonnetModel: appId === 'claude' ? resolveModel(sonnetModel) : undefined,
    opusModel: appId === 'claude' ? resolveModel(opusModel) : undefined,
    haikuModel: appId === 'claude' ? resolveModel(haikuModel) : undefined,
    maskKey: !showRawKey,
  })

  const canSubmit = Boolean(name.trim() && endpoint.trim() && rawKey)
  const scopeSummary = scopeSummaryOf(item)

  const modelOptions = useMemo(
    () => [
      { value: EMPTY_MODEL, label: t('留空（由客户端默认决定）') },
      ...allowedModels.map(entry => ({ value: entry.id, label: entry.label })),
    ],
    [allowedModels],
  )

  const handleCopy = async () => {
    const ok = await copyText(deepLinkReal)
    store.toast(ok ? t('已复制 CC Switch 导入链接') : t('复制失败，请手动选择复制'), ok ? 'success' : 'danger')
  }

  const handleLaunch = () => {
    try {
      const anchor = document.createElement('a')
      anchor.href = deepLinkReal
      anchor.style.display = 'none'
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      store.toast(t('已唤起 CC Switch，请在弹窗中确认导入'), 'success')
    } catch (error) {
      store.toast(
        t('无法打开 CC Switch：{reason}', { reason: error instanceof Error ? error.message : String(error) }),
        'danger',
      )
    }
  }

  const selectModel = (
    label: string,
    value: string,
    onChange: (next: string) => void,
  ) => (
    <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>{label}</span>
      <select className='fc-input' value={value} onChange={event => onChange(event.target.value)}>
        {modelOptions.map(option => (
          <option key={option.value} value={option.value}>{option.label}</option>
        ))}
      </select>
    </label>
  )

  return (
    <BottomSheet
      open
      title={t('导入到 CC Switch')}
      onClose={onClose}
      footer={
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
            {t('需本机已安装 CC Switch，导入前会弹出确认')}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type='button'
              className='fc-btn is-tonal'
              style={{ flex: 1 }}
              disabled={!canSubmit}
              onClick={() => void handleCopy()}
            >
              {t('复制链接')}
            </button>
            <button
              type='button'
              className='fc-btn is-primary'
              style={{ flex: 1 }}
              disabled={!canSubmit}
              onClick={handleLaunch}
            >
              {t('打开 CC Switch')}
            </button>
          </div>
        </div>
      }
    >
      <CommonCard>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 14, fontWeight: 700 }}>{item.name || t('未命名')}</div>
            <div className='fc-mono' style={{ fontSize: 12, color: 'var(--fc-text-secondary)', marginTop: 2 }}>
              {item.masked || maskSecret(rawKey)}
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', marginTop: 2 }}>
              {t('可用范围：{scope}', { scope: scopeSummary })}
            </div>
          </div>
          <TonalChip tone='primary'>{appMeta.protocolHint}</TonalChip>
        </div>
        <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', lineHeight: 1.5 }}>
          {t('将当前网关和所选 API Key 作为供应商导入 CC Switch，不会覆盖你已有的其他供应商。')}
        </div>
      </CommonCard>

      <CommonCard>
        <div style={{ fontSize: 13, fontWeight: 700 }}>{t('导入到哪个工具')}</div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }} role='group' aria-label={t('选择目标工具')}>
          {CC_SWITCH_APPS.map(app => (
            <button
              key={app.id}
              type='button'
              className={`fc-btn is-sm is-pill ${app.id === appId ? 'is-primary' : ''}`}
              aria-pressed={app.id === appId}
              onClick={() => setAppId(app.id)}
            >
              {app.label}
            </button>
          ))}
        </div>
        <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.5 }}>
          {t('已自动填入当前访问地址。点击「打开 CC Switch」将直接唤起本机 CC Switch；若需改用局域网 IP 或其他域名可直接修改。')}
        </div>
      </CommonCard>

      <CommonCard>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>{t('供应商名称')}</span>
          <input
            className='fc-input'
            value={name}
            onChange={event => setName(event.target.value)}
            placeholder='Agent2API'
          />
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>{t('网关地址（Endpoint）')}</span>
          <input
            className='fc-input fc-mono'
            value={endpoint}
            onChange={event => {
              setEndpoint(event.target.value)
              setEndpointDirty(true)
            }}
            placeholder='http://127.0.0.1:3065'
          />
        </label>
      </CommonCard>

      <CommonCard>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 13, fontWeight: 700 }}>{t('默认模型 / 路由分组（可选）')}</span>
          <span style={{ fontSize: 11, color: 'var(--fc-text-tertiary)' }}>{t('仅列出当前 Key 可用的模型与路由组')}</span>
        </div>
        {appId === 'claude' ? (
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            {selectModel(t('主模型'), model, setModel)}
            {selectModel(t('Sonnet 档位'), sonnetModel, setSonnetModel)}
            {selectModel(t('Opus 档位'), opusModel, setOpusModel)}
            {selectModel(t('Haiku 档位'), haikuModel, setHaikuModel)}
          </div>
        ) : (
          selectModel(t('默认模型 / 路由分组（可选）'), model, setModel)
        )}
        {allowedModels.length === 0 ? (
          <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
            {t('当前没有可用模型（账号未登录或清单为空）')}
          </div>
        ) : null}
      </CommonCard>

      <CommonCard>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <button
            type='button'
            className='fc-btn is-sm is-pill'
            onClick={() => setLinkPreviewOpen(open => !open)}
            aria-expanded={linkPreviewOpen}
          >
            {t('查看生成的导入链接')}
          </button>
          {linkPreviewOpen ? (
            <button
              type='button'
              className='fc-btn is-sm is-pill'
              onClick={() => setShowRawKey(raw => !raw)}
            >
              {showRawKey ? t('隐藏密钥') : t('显示完整密钥')}
            </button>
          ) : null}
        </div>
        {linkPreviewOpen ? (
          <div
            className='fc-mono'
            style={{
              fontSize: 11.5,
              lineHeight: 1.55,
              color: 'var(--fc-text-secondary)',
              wordBreak: 'break-all',
              maxHeight: 180,
              overflowY: 'auto',
              background: 'var(--fc-inset)',
              borderRadius: 10,
              padding: 10,
            }}
          >
            {deepLinkPreview}
          </div>
        ) : null}
      </CommonCard>
    </BottomSheet>
  )
}
