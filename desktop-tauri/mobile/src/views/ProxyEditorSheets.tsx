import { useEffect, useRef, useState } from 'react'
import {
  createProxyPoolItem,
  createProxyPoolItems,
  fetchProxySettings,
  saveProxySettings,
  testProxyDraft,
  updateProxyPoolItem,
  type ProxyImportDraft,
  type ProxyImportIssue,
  type ProxyPoolItem,
  type ProxyPoolPayload,
} from '../core/api'
import { ApiError } from '../core/client'
import { t } from '../core/i18n'
import {
  batchAddSummary,
  batchImportReport,
  batchTestSummary,
  buildProxyTestPayload,
  draftFromProxyItem,
  durationText,
  emptyProxyDraft,
  errorMessage,
  parseProxyList,
  proxyAddress,
  proxyDeleteImpact,
  proxyItemName,
  validateProxyDraft,
  validateProxyTestUrl,
  type ProxyDraft,
  type ProxyImportReport,
} from '../core/proxies'
import { pushBackHandler, store } from '../core/store'
import { BottomSheet, CommonCard, CommonSwitch, SegmentedControl } from '../ui/components'
import { GlyphIcon } from '../ui/icons'

function useBackHandler(handler: () => void) {
  const ref = useRef(handler)
  ref.current = handler
  useEffect(() => {
    return pushBackHandler(() => {
      ref.current()
    })
  }, [])
}

function handleLocked(error: unknown, onLocked: () => void): boolean {
  if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
    onLocked()
    return true
  }
  return false
}

function FieldLabel({ children }: { children: string }) {
  return <span style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)' }}>{children}</span>
}

type StatusLine = { text: string; tone: 'muted' | 'success' | 'danger' } | null

function itemToImportDraft(item: ProxyPoolItem): ProxyImportDraft | null {
  if (item.source === 'clash' || !item.port) return null
  return {
    name: item.name || '',
    protocol: item.protocol === 'socks5' ? 'socks5' : 'http',
    host: item.host || '',
    port: item.port,
    username: item.username || '',
    password: item.password || '',
    nonDirect: item.nonDirect === true,
    enabled: true,
  }
}

/* ─── 新增 / 编辑代理 ─────────────────────────────────────── */

export function ProxyEditorSheet({
  item,
  existingItems,
  onClose,
  onSaved,
  onLocked,
}: {
  item: ProxyPoolItem | null
  existingItems: ProxyPoolItem[]
  onClose: () => void
  onSaved: (data: ProxyPoolPayload) => void
  onLocked: () => void
}) {
  const editing = item !== null
  const [mode, setMode] = useState<'single' | 'batch'>('single')
  const [draft, setDraft] = useState<ProxyDraft>(() => (item ? draftFromProxyItem(item) : emptyProxyDraft()))
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [status, setStatus] = useState<StatusLine>(null)

  const [batchText, setBatchText] = useState('')
  const [batchNonDirect, setBatchNonDirect] = useState(false)
  const [batchItems, setBatchItems] = useState<ProxyImportDraft[]>([])
  const [batchIssues, setBatchIssues] = useState<ProxyImportIssue[]>([])
  const [batchNotice, setBatchNotice] = useState('')
  const [batchError, setBatchError] = useState('')
  const [batchBusy, setBatchBusy] = useState(false)
  const [batchProgress, setBatchProgress] = useState<{ done: number; total: number } | null>(null)

  const busy = saving || testing || batchBusy

  useBackHandler(() => {
    if (!busy) onClose()
  })

  function patchDraft(patch: Partial<ProxyDraft>) {
    setDraft(prev => ({ ...prev, ...patch }))
    setStatus(null)
  }

  async function testSingle() {
    if (busy) return
    const built = buildProxyTestPayload(draft)
    if ('error' in built) {
      setStatus({ text: `❌ ${built.error}`, tone: 'danger' })
      return
    }
    setTesting(true)
    setStatus({ text: t('正在连接上游…'), tone: 'muted' })
    try {
      const data = await testProxyDraft(built.proxy)
      if (data?.success) {
        const suffix = durationText(data.durationMs)
        setStatus({
          text: `${t('✅ 出口可用')}${data.ip ? t('　出口 IP {ip}', { ip: data.ip }) : ''}${suffix ? `　${suffix}` : ''}`,
          tone: 'success',
        })
      } else {
        setStatus({ text: `❌ ${data?.error || t('连接失败')}`, tone: 'danger' })
      }
    } catch (error) {
      if (handleLocked(error, onLocked)) return
      setStatus({ text: `❌ ${errorMessage(error)}`, tone: 'danger' })
    } finally {
      setTesting(false)
    }
  }

  async function saveSingle() {
    if (busy) return
    const checked = validateProxyDraft(draft)
    if ('error' in checked) {
      setStatus({ text: `❌ ${checked.error}`, tone: 'danger' })
      return
    }
    setSaving(true)
    setStatus(null)
    try {
      const data = editing
        ? await updateProxyPoolItem({ ...checked.payload, id: item.id })
        : await createProxyPoolItem(checked.payload)
      if (!data || !Array.isArray(data.items)) throw new Error(t('代理列表响应异常'))
      onSaved(data)
      store.toast(
        editing
          ? t('已保存「{name}」', { name: checked.payload.name })
          : t('已新增「{name}」', { name: checked.payload.name }),
        'success',
      )
      onClose()
    } catch (error) {
      if (handleLocked(error, onLocked)) return
      setStatus({ text: `❌ ${errorMessage(error)}`, tone: 'danger' })
    } finally {
      setSaving(false)
    }
  }

  function parseBatch() {
    if (busy) return
    const existing = existingItems.flatMap(entry => {
      const draftItem = itemToImportDraft(entry)
      return draftItem ? [draftItem] : []
    })
    const result = parseProxyList(batchText, batchNonDirect, [...existing, ...batchItems], t)
    setBatchItems(prev => [...prev, ...result.items])
    setBatchText(result.remaining)
    setBatchIssues(result.issues)
    setBatchError('')
    const message = t('已识别 {n} 条代理，跳过 {duplicates} 条重复地址', {
      n: result.items.length,
      duplicates: result.duplicates,
    })
    setBatchNotice(message)
    store.toast(message, result.issues.length > 0 ? 'danger' : 'success')
  }

  async function testBatch() {
    if (busy || !batchItems.length) return
    setBatchBusy(true)
    setBatchError('')
    setBatchProgress({ done: 0, total: batchItems.length })
    let ok = 0
    let failed = 0
    try {
      for (const [index, entry] of batchItems.entries()) {
        setBatchProgress({ done: index, total: batchItems.length })
        try {
          const data = await testProxyDraft({
            source: 'custom',
            protocol: entry.protocol,
            host: entry.host,
            port: entry.port,
            username: entry.username,
            password: entry.password,
            nonDirect: entry.nonDirect,
          })
          if (data?.success) ok += 1
          else failed += 1
        } catch (error) {
          if (handleLocked(error, onLocked)) return
          failed += 1
        }
      }
      const summary = batchTestSummary(ok, failed, batchItems.length)
      store.toast(summary.text, summary.tone)
    } finally {
      setBatchBusy(false)
      setBatchProgress(null)
    }
  }

  async function saveBatch() {
    if (busy || !batchItems.length) return
    const trimmed = batchItems.map(entry => ({ ...entry, name: entry.name.trim() }))
    if (trimmed.some(entry => !entry.name)) {
      setBatchError(t('请填写代理名称'))
      return
    }
    if (trimmed.some(entry => [...entry.name].length > 60)) {
      setBatchError(t('代理名称不能超过 60 个字符'))
      return
    }
    setBatchBusy(true)
    setBatchError('')
    try {
      const data = await createProxyPoolItems(trimmed)
      if (!data?.imported) throw new Error(t('批量添加响应异常，请刷新代理列表确认后再试'))
      if (Array.isArray(data.items)) onSaved(data)
      const report: ProxyImportReport = batchImportReport(data.imported)
      const summary = batchAddSummary(report)
      store.toast(summary.text, summary.tone)
      const finished = new Set<number>([
        ...report.added.map(entry => entry.index),
        ...report.duplicates,
      ])
      setBatchItems(prev => prev.filter((_, index) => !finished.has(index)))
      if (report.errors.length) {
        setBatchError(
          report.errors
            .map(entry => t('第 {line} 行：{error}', { line: entry.index + 1, error: entry.error }))
            .join('\n'),
        )
      } else {
        onClose()
      }
    } catch (error) {
      if (handleLocked(error, onLocked)) return
      setBatchError(errorMessage(error))
    } finally {
      setBatchBusy(false)
    }
  }

  const statusColor =
    status?.tone === 'danger'
      ? 'var(--fc-danger)'
      : status?.tone === 'success'
        ? 'var(--fc-success)'
        : 'var(--fc-text-secondary)'

  return (
    <BottomSheet
      open
      title={editing ? t('编辑代理') : t('新增代理')}
      onClose={() => {
        if (!busy) onClose()
      }}
      footer={
        mode === 'single' ? (
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type='button'
              className='fc-btn is-tonal is-pill is-sm'
              style={{ flex: 1 }}
              disabled={busy}
              onClick={() => void testSingle()}
            >
              {testing ? t('测试中…') : t('测试出口')}
            </button>
            <button
              type='button'
              className='fc-btn is-primary is-pill is-sm'
              style={{ flex: 1 }}
              disabled={busy}
              onClick={() => void saveSingle()}
            >
              {saving ? t('保存中…') : editing ? t('保存') : t('添加单个')}
            </button>
          </div>
        ) : (
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type='button'
              className='fc-btn is-tonal is-pill is-sm'
              style={{ flex: 1 }}
              disabled={busy || !batchItems.length}
              onClick={() => void testBatch()}
            >
              {batchProgress
                ? t('测试中 {done}/{total}', batchProgress)
                : t('批量测试（{n}）', { n: batchItems.length })}
            </button>
            <button
              type='button'
              className='fc-btn is-primary is-pill is-sm'
              style={{ flex: 1 }}
              disabled={busy || !batchItems.length}
              onClick={() => void saveBatch()}
            >
              {batchBusy && !batchProgress ? t('保存中…') : t('批量添加（{n}）', { n: batchItems.length })}
            </button>
          </div>
        )
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12, paddingBottom: 8 }}>
        {!editing ? (
          <SegmentedControl
            options={[
              { id: 'single', label: t('单个添加') },
              { id: 'batch', label: t('批量添加') },
            ]}
            value={mode}
            onChange={value => {
              if (busy) return
              setMode(value)
            }}
          />
        ) : null}

        {mode === 'single' ? (
          <>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <FieldLabel>{t('名称')}</FieldLabel>
              <input
                className='fc-input'
                value={draft.name}
                maxLength={60}
                placeholder={t('例如：香港 HTTP 出口')}
                autoComplete='off'
                spellCheck={false}
                disabled={busy}
                onChange={event => patchDraft({ name: event.currentTarget.value })}
              />
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <FieldLabel>{t('协议')}</FieldLabel>
              <SegmentedControl
                options={[
                  { id: 'http', label: 'HTTP' },
                  { id: 'socks5', label: 'SOCKS5' },
                ]}
                value={draft.protocol}
                onChange={value => {
                  if (!busy) patchDraft({ protocol: value })
                }}
              />
            </div>

            <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end' }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, flex: 1, minWidth: 0 }}>
                <FieldLabel>{t('主机')}</FieldLabel>
                <input
                  className='fc-input'
                  value={draft.host}
                  placeholder='127.0.0.1'
                  autoComplete='off'
                  spellCheck={false}
                  disabled={busy}
                  onChange={event => patchDraft({ host: event.currentTarget.value })}
                />
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, width: 104 }}>
                <FieldLabel>{t('端口')}</FieldLabel>
                <input
                  className='fc-input'
                  type='number'
                  inputMode='numeric'
                  min={1}
                  max={65535}
                  value={draft.port}
                  placeholder='7890'
                  disabled={busy}
                  onChange={event => patchDraft({ port: event.currentTarget.value })}
                />
              </div>
            </div>
            <div style={{ fontSize: 11.5, lineHeight: 1.6, color: 'var(--fc-text-tertiary)' }}>
              {t('地址由网关所在设备访问；本机代理需运行在该设备上。')}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
              <span style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)' }}>
                {t('需要用户名和密码（可选）')}
              </span>
              <CommonSwitch
                checked={draft.useAuth}
                disabled={busy}
                onChange={value => patchDraft({ useAuth: value })}
              />
            </div>
            {draft.useAuth ? (
              <div style={{ display: 'flex', gap: 8 }}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, flex: 1, minWidth: 0 }}>
                  <FieldLabel>{t('用户名')}</FieldLabel>
                  <input
                    className='fc-input'
                    value={draft.username}
                    placeholder={t('可选')}
                    autoComplete='off'
                    disabled={busy}
                    onChange={event => patchDraft({ username: event.currentTarget.value })}
                  />
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, flex: 1, minWidth: 0 }}>
                  <FieldLabel>{t('密码')}</FieldLabel>
                  <input
                    className='fc-input'
                    type='password'
                    value={draft.password}
                    placeholder={t('可选')}
                    autoComplete='new-password'
                    disabled={busy}
                    onChange={event => patchDraft({ password: event.currentTarget.value })}
                  />
                </div>
              </div>
            ) : null}

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
              <span style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)' }}>{t('非直连代理')}</span>
              <CommonSwitch
                checked={draft.nonDirect}
                disabled={busy}
                onChange={value => patchDraft({ nonDirect: value })}
              />
            </div>
            <div style={{ fontSize: 11.5, lineHeight: 1.6, color: 'var(--fc-text-tertiary)' }}>
              {t('非直连会先经过网关所在设备的系统代理，再连接到此代理；系统代理不可用时不会改走直连。')}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
              <span style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)' }}>
                {t('启用（禁用后，使用此代理的账号请求将失败；仍可测试）')}
              </span>
              <CommonSwitch
                checked={draft.enabled}
                disabled={busy}
                onChange={value => patchDraft({ enabled: value })}
              />
            </div>

            {status ? (
              <div role='status' style={{ fontSize: 12.5, lineHeight: 1.6, color: statusColor, whiteSpace: 'pre-wrap' }}>
                {status.text}
              </div>
            ) : null}
          </>
        ) : (
          <>
            <div style={{ fontSize: 12, lineHeight: 1.6, color: 'var(--fc-text-secondary)' }}>
              {t('每行一条，解析后可修改名称、设置非直连并测试，最后保存勾选的代理。')}
            </div>
            <textarea
              className='fc-textarea'
              style={{ minHeight: 128, fontFamily: 'var(--fc-mono, monospace)', fontSize: 12.5, resize: 'vertical' }}
              rows={5}
              value={batchText}
              spellCheck={false}
              autoComplete='off'
              disabled={busy}
              placeholder={
                '192.0.2.1:8080\n192.0.2.1:8080:user:password\nsocks5://user:password@proxy.example:1080\nhttp://[2001:db8::1]:8080{'
                + t('名称')
                + '}'
              }
              onChange={event => {
                setBatchText(event.currentTarget.value)
                setBatchIssues([])
              }}
            />
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
              <span style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)' }}>
                {t('新解析的代理默认使用非直连')}
              </span>
              <CommonSwitch checked={batchNonDirect} disabled={busy} onChange={setBatchNonDirect} />
            </div>
            <div style={{ fontSize: 11.5, lineHeight: 1.6, color: 'var(--fc-text-tertiary)' }}>
              {t('非直连会先经过网关所在设备的系统代理，再连接到此代理；系统代理不可用时不会改走直连。')}
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
              <button
                type='button'
                className='fc-btn is-tonal is-sm is-pill'
                disabled={busy || !batchText.trim()}
                onClick={parseBatch}
              >
                {t('解析')}
              </button>
              <button
                type='button'
                className='fc-btn is-sm is-pill'
                disabled={busy || !batchItems.length}
                onClick={() => {
                  setBatchItems([])
                  setBatchIssues([])
                  setBatchNotice('')
                  setBatchError('')
                }}
              >
                {t('清空已识别')}
              </button>
              <span style={{ marginLeft: 'auto', fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
                {t('已识别 {n} 条 · 已勾选 {selected} 条', {
                  n: batchItems.length,
                  selected: batchItems.length,
                })}
              </span>
            </div>
            {batchNotice ? (
              <div role='status' style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>
                {batchNotice}
              </div>
            ) : null}
            {batchIssues.length ? (
              <div style={{ fontSize: 12, lineHeight: 1.6, color: 'var(--fc-danger)', whiteSpace: 'pre-wrap' }}>
                <div>{t('以下行未能识别，已留在输入框中；修正后可再次解析。')}</div>
                {batchIssues.map(issue => (
                  <div key={issue.line}>
                    {t('第 {line} 行：{error}', { line: issue.line, error: issue.error })}
                  </div>
                ))}
              </div>
            ) : null}
            {batchItems.length ? (
              <CommonCard>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10, maxHeight: 260, overflowY: 'auto' }}>
                  {batchItems.map((entry, index) => (
                    <div
                      key={`${proxyAddress(entry)}-${index}`}
                      style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingBottom: 8, borderBottom: '1px solid var(--fc-border, rgba(127,127,127,.18))' }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <input
                          className='fc-input'
                          style={{ height: 36, fontSize: 13, flex: 1, minWidth: 0 }}
                          maxLength={60}
                          value={entry.name}
                          disabled={busy}
                          onChange={event => {
                            const value = event.currentTarget.value
                            setBatchItems(prev => prev.map((row, rowIndex) => (rowIndex === index ? { ...row, name: value } : row)))
                          }}
                        />
                        <button
                          type='button'
                          className='fc-tonal-icon-btn'
                          style={{ width: 32, minWidth: 32, padding: 0, color: 'var(--fc-danger)' }}
                          disabled={busy}
                          aria-label={t('删除')}
                          onClick={() => setBatchItems(prev => prev.filter((_, rowIndex) => rowIndex !== index))}
                        >
                          <GlyphIcon name='trash' size={16} />
                        </button>
                      </div>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center', fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
                        <span style={{ fontFamily: 'var(--fc-mono, monospace)', wordBreak: 'break-all' }}>
                          {proxyAddress(entry)}
                        </span>
                        {entry.username || entry.password ? <span>{t('已配置认证')}</span> : null}
                        {entry.nonDirect ? <span>{t('非直连')}</span> : null}
                      </div>
                    </div>
                  ))}
                </div>
              </CommonCard>
            ) : (
              <div style={{ fontSize: 12, color: 'var(--fc-text-tertiary)', textAlign: 'center', padding: '8px 0' }}>
                {t('粘贴代理列表后点击「解析」')}
              </div>
            )}
            {batchError ? (
              <div role='alert' style={{ fontSize: 12.5, lineHeight: 1.6, color: 'var(--fc-danger)', whiteSpace: 'pre-wrap' }}>
                {batchError}
              </div>
            ) : null}
          </>
        )}
      </div>
    </BottomSheet>
  )
}

/* ─── 连通性测试设置 ─────────────────────────────────────── */

export function ProxySettingsSheet({
  onClose,
  onLocked,
}: {
  onClose: () => void
  onLocked: () => void
}) {
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [testUrl, setTestUrl] = useState('')
  const [defaultUrl, setDefaultUrl] = useState('')
  const [error, setError] = useState('')
  const lockedRef = useRef(onLocked)
  lockedRef.current = onLocked

  useBackHandler(() => {
    if (!saving) onClose()
  })

  useEffect(() => {
    let alive = true
    void fetchProxySettings()
      .then(data => {
        if (!alive) return
        if (!data || typeof data !== 'object') throw new Error(t('代理设置响应异常'))
        setTestUrl(data.testUrl || '')
        setDefaultUrl(data.defaults?.testUrl || '')
      })
      .catch(error => {
        if (!alive) return
        handleLocked(error, lockedRef.current)
        setError(errorMessage(error))
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [])

  async function save() {
    if (saving || loading) return
    const checked = validateProxyTestUrl(testUrl)
    if ('error' in checked) {
      setError(checked.error)
      return
    }
    setSaving(true)
    setError('')
    try {
      await saveProxySettings(checked.value)
      store.toast(t('✅ 连通性测试设置已保存'), 'success')
      onClose()
    } catch (error) {
      handleLocked(error, onLocked)
      setError(errorMessage(error))
    } finally {
      setSaving(false)
    }
  }

  return (
    <BottomSheet
      open
      title={t('连通性测试设置')}
      onClose={() => {
        if (!saving) onClose()
      }}
      footer={
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <button
            type='button'
            className='fc-btn is-tonal is-pill is-sm'
            disabled={loading || saving}
            onClick={() => {
              setTestUrl('')
              setError('')
            }}
          >
            {t('恢复默认')}
          </button>
          <button
            type='button'
            className='fc-btn is-primary is-pill is-sm'
            style={{ marginLeft: 'auto', flex: 1 }}
            disabled={loading || saving}
            onClick={() => void save()}
          >
            {saving ? t('保存中…') : t('保存设置')}
          </button>
        </div>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10, paddingBottom: 8 }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <FieldLabel>{t('测试目标网址')}</FieldLabel>
          <input
            className='fc-input'
            style={{ fontFamily: 'var(--fc-mono, monospace)', fontSize: 12.5 }}
            value={testUrl}
            placeholder={defaultUrl}
            autoComplete='off'
            spellCheck={false}
            disabled={loading || saving}
            onChange={event => setTestUrl(event.currentTarget.value)}
          />
        </div>
        <div style={{ fontSize: 11.5, lineHeight: 1.6, color: 'var(--fc-text-tertiary)' }}>
          {t('通过代理访问该网址，检查是否能收到 HTTP 响应。留空沿用网关默认值。')}
        </div>
        {loading ? (
          <div style={{ fontSize: 12, color: 'var(--fc-text-tertiary)' }}>{t('加载中…')}</div>
        ) : null}
        {error ? (
          <div role='alert' style={{ fontSize: 12.5, color: 'var(--fc-danger)', whiteSpace: 'pre-wrap' }}>
            ❌ {error}
          </div>
        ) : null}
      </div>
    </BottomSheet>
  )
}

/* ─── 删除确认 ────────────────────────────────────────────── */

export type ProxyDeleteTarget = {
  mode: 'single' | 'batch'
  items: ProxyPoolItem[]
  skipped: number
}

export function ProxyDeleteSheet({
  target,
  onClose,
  onConfirm,
}: {
  target: ProxyDeleteTarget
  onClose: () => void
  onConfirm: (options: { resetUpdateProxy: boolean }) => Promise<void>
}) {
  const [resetUpdateProxy, setResetUpdateProxy] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [error, setError] = useState('')
  const isSingle = target.mode === 'single' && target.items.length === 1
  const single = isSingle ? target.items[0] : null
  const usedAccounts = single?.usedBy || []
  const impact = proxyDeleteImpact(target.items)
  const namesSummary = (() => {
    const names = target.items.slice(0, 8).map(proxyItemName).join(t('、'))
    return target.items.length > 8
      ? t('{names} 等 {n} 条', { names, n: target.items.length })
      : names
  })()

  useBackHandler(() => {
    if (!deleting) onClose()
  })

  async function submit() {
    if (deleting) return
    setDeleting(true)
    setError('')
    try {
      await onConfirm({ resetUpdateProxy: impact.usesUpdateService && resetUpdateProxy })
      onClose()
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setDeleting(false)
    }
  }

  const noteStyle = { fontSize: 12, lineHeight: 1.65, color: 'var(--fc-text-secondary)' } as const

  return (
    <BottomSheet
      open
      title={isSingle ? t('删除代理') : t('批量删除代理')}
      onClose={() => {
        if (!deleting) onClose()
      }}
      footer={
        <div style={{ display: 'flex', gap: 8 }}>
          <button
            type='button'
            className='fc-btn is-tonal is-pill is-sm'
            style={{ flex: 1 }}
            disabled={deleting}
            onClick={onClose}
          >
            {t('取消')}
          </button>
          <button
            type='button'
            className='fc-btn is-danger is-pill is-sm'
            style={{ flex: 1 }}
            disabled={deleting}
            onClick={() => void submit()}
          >
            {deleting ? t('删除中…') : t('删除')}
          </button>
        </div>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10, paddingBottom: 8 }}>
        {single ? (
          <div style={{ fontSize: 14, fontWeight: 600 }}>
            {t('确定删除「{name}」？', { name: proxyItemName(single) })}
          </div>
        ) : (
          <>
            <div style={{ fontSize: 14, fontWeight: 600 }}>
              {t('确定删除选中的 {n} 个代理？', { n: target.items.length })}
            </div>
            {namesSummary ? <div style={noteStyle}>{namesSummary}</div> : null}
          </>
        )}
        {single && usedAccounts.length > 0 ? (
          <div style={noteStyle}>
            {t('有 {n} 个账号正在使用它（{names}）—— 删除后需重新设置这些账号的代理，不会自动直连。', {
              n: usedAccounts.length,
              names: usedAccounts.map(entry => String(entry.name || entry.id || '')).join(t('、')),
            })}
          </div>
        ) : null}
        {!single && impact.usedItemCount > 0 ? (
          <div style={noteStyle}>
            {t('其中 {n} 条正被账号使用 —— 删除后需重新设置相关账号的代理，不会自动直连。', {
              n: impact.usedItemCount,
            })}
          </div>
        ) : null}
        {impact.services.length > 0 ? (
          <div style={noteStyle}>
            {single
              ? t('此代理用于{services}；删除后这些线路将不可用，不会自动回退直连。', {
                  services: impact.services.join(t('、')),
                })
              : t('选中的代理用于{services}；删除后这些线路将不可用，不会自动回退直连。', {
                  services: impact.services.join(t('、')),
                })}
          </div>
        ) : null}
        {impact.usesUpdateService ? (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              padding: '10px 12px',
              borderRadius: 12,
              background: 'var(--fc-block)',
            }}
          >
            <span style={{ fontSize: 12.5, color: 'var(--fc-text)' }}>
              {t('同时将「软件 / 插件更新」出网线路恢复为默认线路')}
            </span>
            <CommonSwitch checked={resetUpdateProxy} disabled={deleting} onChange={setResetUpdateProxy} />
          </div>
        ) : null}
        {target.skipped > 0 ? (
          <div style={noteStyle}>
            {t('另有 {n} 条正在与 EasyClash 同步，将跳过（请到 EasyClash 里删）。', { n: target.skipped })}
          </div>
        ) : null}
        {error ? (
          <div role='alert' style={{ fontSize: 12.5, color: 'var(--fc-danger)', whiteSpace: 'pre-wrap' }}>
            ❌ {error}
          </div>
        ) : null}
      </div>
    </BottomSheet>
  )
}
