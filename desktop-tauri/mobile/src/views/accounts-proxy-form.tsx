import { useEffect, useMemo, useState } from 'react'
import {
  fetchProxyPoolWithClash,
  fetchSystemProxy,
  testProxy,
  testProxyPoolItem,
  type ProxyPoolItem,
  type ProxyPoolResponse,
  type ProxyTestResult,
} from '../core/api'
import {
  ROTATE_TEST_LIMIT,
  clashOptionLabel,
  draftWithSystemProxy,
  initialProxyDraft,
  poolItemLabel,
  proxyDraftOf,
  proxyTestFailureText,
  proxyTestSucceeded,
  readProxyDraft,
  readSystemProxyResponse,
  rotateCandidateIds,
  testRequestForDraft,
  type ProxyDraft,
  type ProxyDraftMode,
  type ProxyProtocol,
  type ProxyReadError,
} from '../core/accounts-proxy'
import { t } from '../core/i18n'
import { store } from '../core/store'
import { BottomSheet, CommonCard, CommonSwitch, SegmentedControl } from '../ui/components'
import { GlyphIcon } from '../ui/icons'
import { PickerSheet, PickerTrigger, type PickerOption } from '../ui/pickers'

export function proxyErrorText(error: ProxyReadError): string {
  switch (error) {
    case 'proxy_retired':
      return t('原代理来源已下线，请选择系统代理、直连、已保存的代理或自定义地址')
    case 'proxy_clash_required':
      return t('请先选择 EasyClash 出口')
    case 'proxy_pool_required':
      return t('请先选择已保存的代理')
    case 'proxy_rotate_required':
      return t('轮询至少要选择一条代理（或改选「全部」）')
    case 'proxy_host_required':
      return t('请填写代理主机地址')
    case 'proxy_port_invalid':
      return t('代理端口必须是 1-65535 的整数')
  }
}

export function accountProxySummary(account: {
  proxy?: {
    source?: string
    id?: string
    label?: string
    protocol?: string
    host?: string
    port?: number | null
    config?: { source?: string; proxyId?: string; listenerUid?: string; host?: string; port?: number; protocol?: string } | null
  } | null
}): string {
  const proxy = account.proxy
  const source = proxy?.config?.source || proxy?.source || 'system'
  if (!proxy || source === 'system') return t('系统代理')
  if (source === 'direct') return t('直连')
  if (source === 'pool') {
    return proxy.label || proxy.config?.proxyId || proxy.id || t('已保存的代理')
  }
  if (source === 'rotate') return t('轮询（换 IP）')
  if (source === 'clash') return 'EasyClash'
  if (source === 'custom') {
    const protocol = proxy.config?.protocol || proxy.protocol || 'http'
    const host = proxy.config?.host || proxy.host || ''
    const port = proxy.config?.port ?? proxy.port ?? ''
    return host ? `${protocol}://${host}:${port}` : proxy.label || t('自定义')
  }
  return t('系统代理')
}

/* ─── 代理表单字段（账号设置 / 添加账号初始设置共用） ───── */

export function AccountProxyFields({
  draft,
  onChange,
  idPrefix,
  allowRotate = false,
  allowSystemImport = false,
  disabled = false,
}: {
  draft: ProxyDraft
  onChange: (next: ProxyDraft) => void
  idPrefix: string
  allowRotate?: boolean
  allowSystemImport?: boolean
  disabled?: boolean
}) {
  const [pool, setPool] = useState<ProxyPoolItem[]>([])
  const [clash, setClash] = useState<ProxyPoolResponse['clash'] | null>(null)
  const [poolLoading, setPoolLoading] = useState(true)
  const [poolError, setPoolError] = useState('')
  const [poolPickerOpen, setPoolPickerOpen] = useState(false)
  const [clashPickerOpen, setClashPickerOpen] = useState(false)
  const [testing, setTesting] = useState(false)
  const [testText, setTestText] = useState('')
  const [testFailed, setTestFailed] = useState(false)
  const [readingSystem, setReadingSystem] = useState(false)
  const [systemError, setSystemError] = useState('')

  const loadPool = (signal?: AbortSignal) => {
    setPoolLoading(true)
    setPoolError('')
    fetchProxyPoolWithClash(signal)
      .then(res => {
        setPool(Array.isArray(res?.items) ? res.items : [])
        setClash(res?.clash || null)
      })
      .catch(err => {
        if (signal?.aborted) return
        setPool([])
        setPoolError(err instanceof Error ? err.message : t('读取代理列表失败'))
      })
      .finally(() => {
        if (!signal?.aborted) setPoolLoading(false)
      })
  }

  useEffect(() => {
    const controller = new AbortController()
    loadPool(controller.signal)
    return () => controller.abort()
  }, [])

  const set = (patch: Partial<ProxyDraft>) => {
    setTestText('')
    setTestFailed(false)
    onChange({ ...draft, ...patch })
  }

  const modeOptions = useMemo(() => {
    const list: Array<{ id: ProxyDraftMode; label: string }> = [
      { id: 'system', label: t('系统代理') },
      { id: 'direct', label: t('直连') },
      { id: 'pool', label: t('已保存的代理') },
    ]
    if (allowRotate || draft.mode === 'rotate') list.push({ id: 'rotate', label: t('轮询（换 IP）') })
    list.push({ id: 'clash', label: 'EasyClash' })
    list.push({ id: 'custom', label: t('自定义') })
    return list
  }, [allowRotate, draft.mode])

  const poolOptions: PickerOption[] = pool.map(item => ({
    value: item.id,
    label: poolItemLabel(item),
    subtitle: item.enabled === false ? t('已禁用') : undefined,
    disabled: item.enabled === false,
  }))
  const clashOptions: PickerOption[] = (clash?.options || [])
    .filter(option => option.uid)
    .map(option => ({
      value: String(option.uid),
      label: clashOptionLabel(option),
      disabled: option.enabled === false,
    }))
  const selectedPool = pool.find(item => item.id === draft.proxyId)
  const selectedClash = (clash?.options || []).find(option => option.uid === draft.listenerUid)

  const handleImportSystem = async () => {
    if (readingSystem) return
    setReadingSystem(true)
    setSystemError('')
    try {
      const raw = await fetchSystemProxy()
      const parsed = readSystemProxyResponse(raw)
      if (!parsed.ok) {
        setSystemError(parsed.error === 'system_proxy_missing'
          ? t('网关电脑未检测到可导入的系统代理；请手动填写，或选择已保存的代理。')
          : t('系统代理信息无效，请手动填写。'))
        return
      }
      onChange(draftWithSystemProxy(draft, parsed.proxy))
    } catch (err) {
      setSystemError(err instanceof Error ? err.message : t('读取系统代理失败'))
    } finally {
      setReadingSystem(false)
    }
  }

  const handleTest = async () => {
    if (testing) return
    const request = testRequestForDraft(draft)
    if (request.kind === 'error') {
      setTestFailed(true)
      setTestText(proxyErrorText(request.error))
      return
    }
    setTesting(true)
    setTestFailed(false)
    setTestText(t('正在连接上游…'))
    try {
      if (request.kind === 'pool') {
        const result = await testProxyPoolItem(request.id)
        showSingleTestResult(result)
        return
      }
      if (request.kind === 'rotate') {
        const ids = request.ids.length ? request.ids : rotateCandidateIds(draft, pool)
        if (!ids.length) {
          setTestFailed(true)
          setTestText(t('轮询至少要选择一条代理（或改选「全部」）'))
          return
        }
        const targets = ids.slice(0, ROTATE_TEST_LIMIT)
        let ok = 0
        const failures: string[] = []
        for (const id of targets) {
          const name = pool.find(item => item.id === id)?.name || pool.find(item => item.id === id)?.id || id
          try {
            const result = await testProxyPoolItem(id)
            if (proxyTestSucceeded(result)) ok += 1
            else failures.push(`${name}（${proxyTestFailureText(result) || t('连接失败')}）`)
          } catch (err) {
            failures.push(`${name}（${err instanceof Error ? err.message : t('连接失败')}）`)
          }
        }
        const rest = ids.length - targets.length
        let summary = t('✅ {ok}/{total} 个出口可用', { ok, total: targets.length })
        if (rest > 0) summary += t('（只测了前 {limit} 个，还有 {rest} 个未测）', { limit: ROTATE_TEST_LIMIT, rest })
        if (failures.length) summary += `　${failures.join(t('；'))}`
        setTestFailed(failures.length > 0)
        setTestText(summary)
        return
      }
      const result = await testProxy({ proxy: request.proxy })
      showSingleTestResult(result)
    } catch (err) {
      setTestFailed(true)
      setTestText(err instanceof Error ? err.message : t('连接失败'))
    } finally {
      setTesting(false)
    }
  }

  const showSingleTestResult = (result: ProxyTestResult) => {
    if (proxyTestSucceeded(result)) {
      const parts = [t('✅ 出口可用')]
      if (result.status !== undefined && result.status !== null && result.status !== '') {
        parts.push(`HTTP ${String(result.status)}`)
      }
      if (result.ip) parts.push(t('出口 IP {ip}', { ip: result.ip }))
      if (typeof result.durationMs === 'number') parts.push(`${result.durationMs}ms`)
      setTestFailed(false)
      setTestText(parts.join(' · '))
    } else {
      setTestFailed(true)
      setTestText(`❌ ${proxyTestFailureText(result) || t('连接失败')}`)
    }
  }

  const poolHint = poolError
    ? t('读取失败：{error}', { error: poolError })
    : poolLoading
      ? t('正在读取代理列表…')
      : pool.length
        ? t('地址与端口由「网络代理」页管理：那边改一次、测一次，所有引用它的账号一起生效')
        : t('「网络代理」页还没有出口 —— 去那里添加手动地址或同步 EasyClash 的端点')

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        {modeOptions.map(option => (
          <button
            key={option.id}
            type='button'
            className={`fc-filter-pill ${draft.mode === option.id ? 'is-active' : ''}`}
            disabled={disabled}
            onClick={() => set({ mode: option.id })}
          >
            {option.label}
          </button>
        ))}
      </div>

      {draft.mode === 'pool' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ display: 'flex', gap: 8 }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <PickerTrigger
                valueLabel={selectedPool ? poolItemLabel(selectedPool) : draft.proxyId ? t('当前代理不可用，请重新选择') : undefined}
                placeholder={poolLoading ? t('正在读取…') : pool.length ? t('请选择代理') : t('还没有保存的代理')}
                disabled={disabled || !pool.length}
                onClick={() => setPoolPickerOpen(true)}
                ariaLabel={t('已保存的代理')}
              />
            </div>
            <button
              type='button'
              className='fc-btn is-sm'
              disabled={disabled || poolLoading}
              onClick={() => loadPool()}
            >
              {t('重新读取')}
            </button>
          </div>
          <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.45 }}>{poolHint}</div>
          <PickerSheet
            open={poolPickerOpen}
            title={t('已保存的代理')}
            searchable
            options={poolOptions}
            value={draft.proxyId}
            onSelect={value => set({ proxyId: value })}
            onClose={() => setPoolPickerOpen(false)}
          />
        </div>
      ) : null}

      {draft.mode === 'rotate' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
            <div>
              <div style={{ fontSize: 12.5, fontWeight: 600 }}>{t('全部代理节点（推荐）')}</div>
              <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.45 }}>
                {t('「网络代理」页里每个启用的出口轮流使用；之后新加的出口自动加入')}
              </div>
            </div>
            <CommonSwitch
              checked={draft.rotateAll}
              disabled={disabled}
              onChange={next => set({ rotateAll: next })}
            />
          </div>
          {!draft.rotateAll ? (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {pool.filter(item => item.enabled !== false).map(item => {
                const active = draft.rotateIds.includes(item.id)
                return (
                  <button
                    key={item.id}
                    type='button'
                    className={`fc-filter-pill ${active ? 'is-active' : ''}`}
                    disabled={disabled}
                    onClick={() => set({
                      rotateIds: active
                        ? draft.rotateIds.filter(id => id !== item.id)
                        : [...draft.rotateIds, item.id],
                    })}
                  >
                    {active ? <GlyphIcon name='check' size={13} /> : null}
                    <span>{poolItemLabel(item)}</span>
                  </button>
                )
              })}
              {pool.length === 0 ? (
                <span style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>{poolHint}</span>
              ) : null}
            </div>
          ) : null}
          <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.45 }}>
            {t('每条请求换一个出口（按顺序轮流），上游看到的 IP 因此是变化的；出口的地址与端口由「网络代理」页管理')}
          </div>
        </div>
      ) : null}

      {draft.mode === 'clash' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ display: 'flex', gap: 8 }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <PickerTrigger
                valueLabel={selectedClash && selectedClash.uid
                  ? clashOptionLabel(selectedClash)
                  : draft.listenerUid ? t('当前代理不可用，请重新选择') : undefined}
                placeholder={clash?.available === false ? t('未检测到 EasyClash 配置') : t('请选择出口')}
                disabled={disabled || !clashOptions.length}
                onClick={() => setClashPickerOpen(true)}
                ariaLabel='EasyClash'
              />
            </div>
            <button
              type='button'
              className='fc-btn is-sm'
              disabled={disabled || poolLoading}
              onClick={() => loadPool()}
            >
              {t('重新读取')}
            </button>
          </div>
          <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.45 }}>
            {clash?.available === false
              ? t('不可用：{error}', { error: clash.error || t('未检测到 EasyClash 配置') })
              : t('读取自 {dir}；端口由 EasyClash 管理，这里实时同步', { dir: clash?.dir || 'EasyClash' })}
          </div>
          <PickerSheet
            open={clashPickerOpen}
            title='EasyClash'
            searchable
            options={clashOptions}
            value={draft.listenerUid}
            onSelect={value => set({ listenerUid: value })}
            onClose={() => setClashPickerOpen(false)}
          />
        </div>
      ) : null}

      {draft.mode === 'custom' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)', fontWeight: 600 }}>{t('协议')}</span>
            <SegmentedControl<ProxyProtocol>
              inCard
              options={[
                { id: 'http', label: 'HTTP' },
                { id: 'socks5', label: 'SOCKS5' },
              ]}
              value={draft.protocol}
              onChange={protocol => set({ protocol })}
            />
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 110px', gap: 8 }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)', fontWeight: 600 }}>{t('主机')}</span>
              <input
                type='text'
                className='fc-input fc-mono'
                placeholder='127.0.0.1'
                disabled={disabled}
                value={draft.host}
                onChange={e => set({ host: e.target.value })}
              />
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)', fontWeight: 600 }}>{t('端口')}</span>
              <input
                type='number'
                className='fc-input'
                min={1}
                max={65535}
                placeholder='7890'
                disabled={disabled}
                value={draft.port}
                onChange={e => set({ port: e.target.value })}
              />
            </div>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)', fontWeight: 600 }}>{t('用户名')}</span>
              <input
                type='text'
                className='fc-input'
                autoComplete='off'
                placeholder={t('可选')}
                disabled={disabled}
                value={draft.username}
                onChange={e => set({ username: e.target.value })}
              />
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)', fontWeight: 600 }}>{t('密码')}</span>
              <input
                type='password'
                className='fc-input'
                autoComplete='new-password'
                placeholder={t('可选')}
                disabled={disabled}
                value={draft.password}
                onChange={e => set({ password: e.target.value })}
              />
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
            <div>
              <div style={{ fontSize: 12.5, fontWeight: 600 }}>{t('非直连代理')}</div>
              <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.45 }}>
                {t('非直连会先经过网关所在设备的系统代理，再连接到此代理；系统代理不可用时不会改走直连。')}
              </div>
            </div>
            <CommonSwitch
              checked={draft.nonDirect}
              disabled={disabled}
              onChange={next => set({ nonDirect: next })}
            />
          </div>
          {allowSystemImport ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, alignItems: 'flex-start' }}>
              <button
                type='button'
                className='fc-btn is-sm is-tonal is-pill'
                disabled={disabled || readingSystem}
                onClick={() => void handleImportSystem()}
              >
                {readingSystem ? t('正在读取…') : t('填入系统代理')}
              </button>
              <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.45 }}>
                {t('读取网关电脑当前的 HTTPS 系统代理，填入自定义地址；后续系统设置变化不会自动同步。')}
              </div>
              {systemError ? (
                <div style={{ fontSize: 11.5, color: 'var(--fc-danger)' }}>{systemError}</div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <button
          type='button'
          className='fc-btn is-sm is-tonal is-pill'
          style={{ alignSelf: 'flex-start' }}
          disabled={disabled || testing}
          onClick={() => void handleTest()}
        >
          {testing ? t('测试中…') : t('测试出口')}
        </button>
        {testText ? (
          <div
            style={{
              fontSize: 12,
              lineHeight: 1.45,
              color: testFailed ? 'var(--fc-danger)' : 'var(--fc-success, var(--fc-primary))',
              wordBreak: 'break-word',
            }}
          >
            {testText}
          </div>
        ) : null}
      </div>

      {draft.mode !== 'system' ? (
        <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.45 }}>
          {t('所选代理只作用于当前账号，后续转发与余额查询继续使用。')}
        </div>
      ) : null}
    </div>
  )
}

/* ─── 账号详情里的代理编辑弹层 ───────────────────────────── */

export function AccountProxySheet({
  account,
  allowRotate,
  onClose,
  onSave,
}: {
  account: {
    proxy?: {
      source?: string
      id?: string
      label?: string
      protocol?: string
      host?: string
      port?: number | null
      config?: {
        source?: string
        proxyId?: string
        proxyIds?: string[]
        all?: boolean
        listenerUid?: string
        protocol?: string
        host?: string
        port?: number
        username?: string
        password?: string
        nonDirect?: boolean
      } | null
    } | null
  }
  allowRotate: boolean
  onClose: () => void
  onSave: (draft: ProxyDraft) => Promise<void>
}) {
  const [draft, setDraft] = useState<ProxyDraft>(() => proxyDraftOf(account))
  const [busy, setBusy] = useState(false)

  const handleSave = async () => {
    if (busy) return
    const parsed = readProxyDraft(draft)
    if (!parsed.ok) {
      store.toast(proxyErrorText(parsed.error), 'danger')
      return
    }
    setBusy(true)
    try {
      await onSave(draft)
    } finally {
      setBusy(false)
    }
  }

  return (
    <BottomSheet
      open
      title={t('出站网络代理')}
      onClose={() => {
        if (!busy) onClose()
      }}
      footer={
        <div style={{ display: 'flex', gap: 10, width: '100%' }}>
          <button type='button' className='fc-btn' style={{ flex: 1 }} disabled={busy} onClick={onClose}>
            {t('取消')}
          </button>
          <button
            type='button'
            className='fc-btn is-primary'
            style={{ flex: 1 }}
            disabled={busy}
            onClick={() => void handleSave()}
          >
            {busy ? t('保存中…') : t('保存')}
          </button>
        </div>
      }
    >
      <CommonCard>
        <AccountProxyFields
          draft={draft}
          onChange={setDraft}
          idPrefix='account-proxy'
          allowRotate={allowRotate}
          allowSystemImport
          disabled={busy}
        />
      </CommonCard>
    </BottomSheet>
  )
}

export { initialProxyDraft }
