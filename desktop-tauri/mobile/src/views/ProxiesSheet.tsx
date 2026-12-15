import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  loadProxyPool,
  removeProxyPoolItem,
  setProxyPoolItemEnabled,
  syncClashProxyPool,
  testProxyPoolItem,
  type ProxyPoolItem,
  type ProxyPoolPayload,
  type ProxyTestResult,
} from '../core/api'
import { ApiError } from '../core/client'
import { copyText, formatDateTime } from '../core/format'
import { t } from '../core/i18n'
import {
  batchTestSummary,
  canEditProxyItem,
  canRemoveProxyItem,
  canToggleProxyItem,
  durationText,
  errorMessage,
  filterProxyItems,
  formatProxyUsageAccount,
  proxyItemName,
  proxyItemState,
  proxyPoolSummary,
  proxyServiceLabels,
  proxyStatusCounts,
  proxySummaryText,
  removeResultMessage,
  splitRemovable,
  syncResultMessage,
  testResultMessage,
  proxyItemAddress,
  type ProxyPoolFilter,
  type ProxyProtocolFilter,
  type ProxyStatusFilter,
} from '../core/proxies'
import { pushBackHandler, store } from '../core/store'
import { BottomSheet, CommonCard, CommonSwitch, EmptyBlock, SearchField, TonalChip } from '../ui/components'
import { GlyphIcon } from '../ui/icons'
import { ProxyDeleteSheet, ProxyEditorSheet, ProxySettingsSheet, type ProxyDeleteTarget } from './ProxyEditorSheets'

function isLockedError(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 401 || error.status === 403)
}

function StatusDot({ tone }: { tone: 'success' | 'danger' | 'muted' }) {
  const color =
    tone === 'success'
      ? 'var(--fc-success)'
      : tone === 'danger'
        ? 'var(--fc-danger)'
        : 'var(--fc-text-tertiary)'
  return (
    <span
      aria-hidden='true'
      style={{
        display: 'inline-block',
        width: 7,
        height: 7,
        borderRadius: '50%',
        background: color,
        flexShrink: 0,
      }}
    />
  )
}

function ProxyTestStatus({ item, testing }: { item: ProxyPoolItem; testing: boolean }) {
  if (testing) {
    return (
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--fc-text-secondary)' }}>
        <StatusDot tone='muted' />
        {t('测试中…')}
      </span>
    )
  }
  const last = item.lastTest
  if (item.resolveError) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--fc-danger)' }}>
          <StatusDot tone='danger' />
          {t('不可用')}
        </span>
        <span style={{ fontSize: 11.5, color: 'var(--fc-danger)', wordBreak: 'break-word' }}>{item.resolveError}</span>
        {last?.at ? (
          <span style={{ fontSize: 11, color: 'var(--fc-text-tertiary)', fontFamily: 'var(--fc-mono, monospace)' }}>
            {formatDateTime(last.at)}
            {last.success && last.ip ? ` · ${last.ip}` : ''}
          </span>
        ) : null}
      </div>
    )
  }
  if (!last?.at) {
    return (
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--fc-text-tertiary)' }}>
        <StatusDot tone='muted' />
        {t('未检测')}
      </span>
    )
  }
  const detail = last.success ? last.ip || '' : last.error || t('连接失败')
  const took = durationText(last.durationMs)
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
        <StatusDot tone={last.success ? 'success' : 'danger'} />
        <span>{last.success ? t('可用') : t('失败')}</span>
        {took ? (
          <span style={{ fontFamily: 'var(--fc-mono, monospace)', fontSize: 11, color: 'var(--fc-text-tertiary)' }}>
            {took}
          </span>
        ) : null}
      </span>
      <span style={{ display: 'flex', flexWrap: 'wrap', gap: 4, fontSize: 11, fontFamily: 'var(--fc-mono, monospace)' }}>
        <span style={{ color: 'var(--fc-text-tertiary)' }}>{formatDateTime(last.at)}</span>
        <span style={{ color: last.success ? 'var(--fc-text-secondary)' : 'var(--fc-danger)', wordBreak: 'break-all' }}>
          {detail}
        </span>
      </span>
    </div>
  )
}

function ProxyCard({
  item,
  testing,
  busy,
  selectionMode,
  selected,
  onToggleSelect,
  onToggleEnabled,
  onTest,
  onEdit,
  onDelete,
}: {
  item: ProxyPoolItem
  testing: boolean
  busy: boolean
  selectionMode: boolean
  selected: boolean
  onToggleSelect: () => void
  onToggleEnabled: (enabled: boolean) => void
  onTest: () => void
  onEdit: () => void
  onDelete: () => void
}) {
  const [usageOpen, setUsageOpen] = useState(false)
  const address = proxyItemAddress(item)
  const usedBy = item.usedBy || []
  const services = proxyServiceLabels(item)
  const clash = item.source === 'clash'
  const disabled = item.enabled === false
  const removable = canRemoveProxyItem(item)
  const editable = canEditProxyItem(item)
  const state = proxyItemState(item)

  async function copyAddress() {
    if (!address) return
    const ok = await copyText(address)
    if (ok) store.toast(t('已复制：{text}', { text: address }), 'success')
  }

  return (
    <div style={{ opacity: disabled ? 0.72 : 1 }}>
      <CommonCard>
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5, minWidth: 0, flex: 1 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 14.5, fontWeight: 700, wordBreak: 'break-word' }}>
                {item.name || t('未命名')}
              </span>
              <TonalChip>{clash ? 'EasyClash' : t('手动添加')}</TonalChip>
              {item.nonDirect ? <TonalChip>{t('非直连')}</TonalChip> : null}
              {disabled ? <TonalChip tone='warning'>{t('已禁用')}</TonalChip> : null}
              {state === 'fail' && !item.resolveError ? <TonalChip tone='danger'>{t('失败')}</TonalChip> : null}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
              {address ? (
                <>
                  <span
                    title={item.resolveError || address}
                    style={{
                      fontFamily: 'var(--fc-mono, monospace)',
                      fontSize: 12,
                      color: 'var(--fc-text-secondary)',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {address}
                  </span>
                  <button
                    type='button'
                    className='fc-tonal-icon-btn'
                    style={{ width: 28, minWidth: 28, padding: 0, flexShrink: 0 }}
                    onClick={() => void copyAddress()}
                    aria-label={t('复制地址')}
                    title={t('复制地址')}
                  >
                    <GlyphIcon name='copy' size={14} />
                  </button>
                </>
              ) : (
                <span style={{ fontSize: 12, color: 'var(--fc-text-tertiary)' }}>{t('地址不完整')}</span>
              )}
            </div>
            {clash && !removable ? (
              <div style={{ fontSize: 11, color: 'var(--fc-text-tertiary)' }}>{t('只读：在 EasyClash 里改')}</div>
            ) : null}
          </div>
          {selectionMode ? (
            <button
              type='button'
              className={`fc-btn is-sm is-pill ${selected ? 'is-primary' : 'is-tonal'}`}
              style={{ flexShrink: 0 }}
              onClick={onToggleSelect}
            >
              {selected ? t('已选') : t('选择')}
            </button>
          ) : (
            <CommonSwitch
              checked={!disabled}
              disabled={busy || testing || !canToggleProxyItem(item)}
              onChange={onToggleEnabled}
            />
          )}
        </div>

        <ProxyTestStatus item={item} testing={testing} />

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {usedBy.length > 0 ? (
            <button
              type='button'
              className='fc-btn is-sm is-pill'
              style={{ alignSelf: 'flex-start', height: 28, padding: '0 10px', fontSize: 11.5 }}
              onClick={() => setUsageOpen(value => !value)}
            >
              {t('{n} 个账号在用', { n: usedBy.length })}
              <GlyphIcon name={usageOpen ? 'chevron-down' : 'chevron-right'} size={13} />
            </button>
          ) : null}
          {services.length > 0 ? (
            <div style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)' }}>{services.join(' · ')}</div>
          ) : null}
          {!usedBy.length && !services.length ? (
            <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>{t('暂未使用')}</div>
          ) : null}
          {usageOpen && usedBy.length > 0 ? (
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
                padding: '8px 10px',
                borderRadius: 12,
                background: 'var(--fc-block)',
              }}
            >
              {usedBy.map((entry, index) => (
                <div
                  key={entry.id || `${entry.name || 'account'}-${index}`}
                  style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, fontSize: 12 }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                    {entry.providerLabel || entry.provider ? (
                      <TonalChip>{entry.providerLabel || entry.provider}</TonalChip>
                    ) : null}
                    <span
                      title={formatProxyUsageAccount(entry)}
                      style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                    >
                      {entry.name || entry.id || t('未命名')}
                    </span>
                  </span>
                  {entry.enabled === false ? (
                    <span style={{ fontSize: 11, color: 'var(--fc-text-tertiary)', flexShrink: 0 }}>{t('已禁用')}</span>
                  ) : null}
                </div>
              ))}
            </div>
          ) : null}
        </div>

        {!selectionMode ? (
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
            {editable ? (
              <button type='button' className='fc-btn is-sm is-pill' disabled={busy} onClick={onEdit}>
                {t('编辑')}
              </button>
            ) : null}
            {removable ? (
              <button type='button' className='fc-btn is-danger is-sm is-pill' disabled={busy} onClick={onDelete}>
                {t('删除')}
              </button>
            ) : null}
            <button type='button' className='fc-btn is-tonal is-sm is-pill' disabled={busy} onClick={onTest}>
              {testing ? t('测试中…') : t('测试')}
            </button>
          </div>
        ) : null}
      </CommonCard>
    </div>
  )
}

export function ProxiesSheet({ onClose }: { onClose: () => void }) {
  const [items, setItems] = useState<ProxyPoolItem[]>([])
  const [ready, setReady] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [locked, setLocked] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [testing, setTesting] = useState<string | null>(null)
  const [pending, setPending] = useState<Set<string>>(new Set())
  const [batchBusy, setBatchBusy] = useState(false)
  const [batchProgress, setBatchProgress] = useState<{ done: number; total: number } | null>(null)
  const [query, setQuery] = useState('')
  const [protocol, setProtocol] = useState<ProxyProtocolFilter>('all')
  const [status, setStatus] = useState<ProxyStatusFilter>('all')
  const [selectionMode, setSelectionMode] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [editor, setEditor] = useState<{ item: ProxyPoolItem | null } | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<ProxyDeleteTarget | null>(null)

  const busy = syncing || batchBusy || testing !== null || pending.size > 0
  const alive = useRef(true)
  const seq = useRef(0)
  const backRef = useRef({ busy, nested: false, onClose })
  backRef.current = {
    busy,
    nested: Boolean(editor || settingsOpen || deleteTarget),
    onClose,
  }

  const applyItems = useCallback((next: ProxyPoolItem[]) => {
    setItems(next)
    setSelected(prev => {
      if (!prev.size) return prev
      const aliveIds = new Set(next.map(entry => entry.id))
      const pruned = new Set([...prev].filter(id => aliveIds.has(id)))
      return pruned.size === prev.size ? prev : pruned
    })
  }, [])

  const applyPayload = useCallback((data: ProxyPoolPayload | null | undefined) => {
    if (!data || !Array.isArray(data.items)) return
    applyItems(data.items)
  }, [applyItems])

  const load = useCallback(async () => {
    const token = ++seq.current
    setLoading(true)
    try {
      const data = await loadProxyPool()
      if (!alive.current || token !== seq.current) return
      if (!data || !Array.isArray(data.items)) throw new Error(t('代理列表响应异常'))
      applyItems(data.items)
      setReady(true)
      setError('')
    } catch (failure) {
      if (!alive.current || token !== seq.current) return
      if (isLockedError(failure)) {
        setLocked(true)
        return
      }
      const message = errorMessage(failure)
      setError(message)
      store.toast(t('代理列表加载失败：{reason}', { reason: message }), 'danger')
    } finally {
      if (alive.current && token === seq.current) setLoading(false)
    }
  }, [applyItems])

  useEffect(() => {
    alive.current = true
    void load()
    return () => {
      alive.current = false
      seq.current += 1
    }
  }, [load])

  useEffect(() => {
    return pushBackHandler(() => {
      const cur = backRef.current
      if (cur.busy || cur.nested) return
      cur.onClose()
    })
  }, [])

  async function toggleItem(item: ProxyPoolItem, enabled: boolean) {
    if (busy) return
    setPending(prev => new Set(prev).add(item.id))
    try {
      const data = await setProxyPoolItemEnabled(item.id, enabled)
      applyPayload(data)
      const name = proxyItemName(item)
      store.toast(
        enabled ? t('已启用「{name}」', { name }) : t('已禁用「{name}」', { name }),
        'success',
      )
    } catch (failure) {
      if (isLockedError(failure)) {
        setLocked(true)
        return
      }
      store.toast(t('保存失败：{reason}', { reason: errorMessage(failure) }), 'danger')
    } finally {
      setPending(prev => {
        const next = new Set(prev)
        next.delete(item.id)
        return next
      })
    }
  }

  async function testItem(item: ProxyPoolItem) {
    if (busy) return
    setTesting(item.id)
    try {
      const data = await testProxyPoolItem(item.id)
      if (Array.isArray(data?.items)) applyItems(data.items)
      const summary = testResultMessage(proxyItemName(item), (data || {}) as ProxyTestResult)
      store.toast(summary.text, summary.tone)
      if (data?.saveError) store.toast(t('测试结果没能记下：{reason}', { reason: data.saveError }), 'danger')
    } catch (failure) {
      if (isLockedError(failure)) {
        setLocked(true)
        return
      }
      store.toast(t('测试失败：{reason}', { reason: errorMessage(failure) }), 'danger')
    } finally {
      setTesting(null)
    }
  }

  async function syncClash() {
    if (busy) return
    setSyncing(true)
    try {
      const data = await syncClashProxyPool()
      if (!data || !Array.isArray(data.items)) throw new Error(t('代理列表响应异常'))
      applyItems(data.items)
      const summary = syncResultMessage(data)
      store.toast(summary.text, summary.tone)
    } catch (failure) {
      if (isLockedError(failure)) {
        setLocked(true)
        return
      }
      store.toast(t('同步失败：{reason}', { reason: errorMessage(failure) }), 'danger')
    } finally {
      setSyncing(false)
    }
  }

  async function batchTest() {
    if (busy) return
    const targets = items.filter(item => selected.has(item.id))
    if (!targets.length) return
    setBatchBusy(true)
    let ok = 0
    let failed = 0
    let saveError = ''
    try {
      for (const [index, item] of targets.entries()) {
        setTesting(item.id)
        setBatchProgress({ done: index, total: targets.length })
        try {
          const data = await testProxyPoolItem(item.id)
          if (Array.isArray(data?.items)) applyItems(data.items)
          if (data?.success) ok += 1
          else failed += 1
          if (data?.saveError && !saveError) saveError = data.saveError
        } catch (failure) {
          if (isLockedError(failure)) {
            setLocked(true)
            return
          }
          failed += 1
        }
        setBatchProgress({ done: index + 1, total: targets.length })
      }
      const summary = batchTestSummary(ok, failed, targets.length)
      store.toast(summary.text, summary.tone)
      if (saveError) store.toast(t('部分测试结果没能记下：{reason}', { reason: saveError }), 'danger')
    } finally {
      setTesting(null)
      setBatchBusy(false)
      setBatchProgress(null)
    }
  }

  function askBatchDelete() {
    const picked = items.filter(item => selected.has(item.id))
    if (!picked.length) return
    const { deletable, skipped } = splitRemovable(picked)
    if (!deletable.length) {
      if (skipped) {
        store.toast(t('选中的 {n} 条正在与 EasyClash 同步，不能删除（请到 EasyClash 里删）', { n: skipped }), 'danger')
      }
      return
    }
    setDeleteTarget({ mode: 'batch', items: deletable, skipped })
  }

  async function confirmDelete(options: { resetUpdateProxy: boolean }) {
    const target = deleteTarget
    if (!target) return
    if (target.mode === 'single' && target.items.length === 1) {
      const item = target.items[0]
      setPending(prev => new Set(prev).add(item.id))
      try {
        const data = await removeProxyPoolItem(item.id, options)
        applyPayload(data)
        store.toast(removeResultMessage(proxyItemName(item), data), 'success')
      } catch (failure) {
        if (isLockedError(failure)) {
          setLocked(true)
          return
        }
        store.toast(t('删除失败：{reason}', { reason: errorMessage(failure) }), 'danger')
      } finally {
        setPending(prev => {
          const next = new Set(prev)
          next.delete(item.id)
          return next
        })
      }
      return
    }
    setBatchBusy(true)
    let done = 0
    let failed = 0
    let firstError = ''
    let updateProxyReset = false
    let resetSaveFailed = false
    const removedIds: string[] = []
    try {
      for (const [index, item] of target.items.entries()) {
        setBatchProgress({ done: index, total: target.items.length })
        try {
          const data = await removeProxyPoolItem(item.id, options)
          applyPayload(data)
          done += 1
          removedIds.push(item.id)
          if (data?.updateProxyReset) {
            updateProxyReset = true
            if (data.updateProxyResetSaved === false) resetSaveFailed = true
          }
        } catch (failure) {
          if (isLockedError(failure)) {
            setLocked(true)
            break
          }
          failed += 1
          if (!firstError) firstError = errorMessage(failure)
        }
        setBatchProgress({ done: index + 1, total: target.items.length })
      }
      const parts = [t('已删除 {n} 个代理', { n: done })]
      if (updateProxyReset) parts.push(t('更新出网线路已恢复为默认线路'))
      if (target.skipped) parts.push(t('跳过 {n} 个（EasyClash 同步）', { n: target.skipped }))
      if (failed) parts.push(t('失败 {n} 个（{reason}）', { n: failed, reason: firstError }))
      const joined = parts.join(t('，'))
      store.toast(failed ? joined : `✅ ${joined}`, failed ? 'danger' : 'success')
      if (resetSaveFailed) {
        store.toast(t('更新出网线路已切回默认线路，但写入磁盘失败（重启后会恢复原线路）'), 'danger')
      }
      if (removedIds.length) {
        setSelected(prev => {
          const next = new Set(prev)
          for (const id of removedIds) next.delete(id)
          return next
        })
      }
    } finally {
      setBatchBusy(false)
      setBatchProgress(null)
    }
  }

  const summary = useMemo(() => proxyPoolSummary(items), [items])
  const counts = useMemo(() => proxyStatusCounts(items), [items])
  const filter: ProxyPoolFilter = { keyword: query, protocol, status }
  const shown = useMemo(() => filterProxyItems(items, filter), [items, query, protocol, status])

  function clearFilters() {
    setQuery('')
    setProtocol('all')
    setStatus('all')
  }

  const statusOptions: Array<{ id: ProxyStatusFilter; label: string }> = [
    { id: 'all', label: t('全部') },
    { id: 'ok', label: t('可用') },
    { id: 'fail', label: t('失败') },
    { id: 'none', label: t('未检测') },
    { id: 'off', label: t('已禁用') },
  ]
  const protocolOptions: Array<{ id: ProxyProtocolFilter; label: string }> = [
    { id: 'all', label: t('全部协议') },
    { id: 'http', label: 'HTTP' },
    { id: 'socks5', label: 'SOCKS5' },
  ]

  return (
    <BottomSheet
      open
      title={
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          <span>{t('网络代理')}</span>
          {ready ? <TonalChip>{items.length}</TonalChip> : null}
        </span>
      }
      onClose={onClose}
      actions={
        <button
          type='button'
          className='fc-btn is-sm is-pill'
          disabled={loading || busy || locked}
          onClick={() => void load()}
        >
          {loading ? t('刷新中…') : t('刷新')}
        </button>
      }
      footer={
        selectionMode && ready && !locked ? (
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              type='button'
              className='fc-btn is-tonal is-sm is-pill'
              style={{ flex: 1 }}
              disabled={busy || selected.size === 0}
              onClick={() => void batchTest()}
            >
              {batchProgress
                ? t('测试中 {done}/{total}', batchProgress)
                : t('批量测试')}
            </button>
            <button
              type='button'
              className='fc-btn is-danger is-sm is-pill'
              style={{ flex: 1 }}
              disabled={busy || selected.size === 0}
              onClick={askBatchDelete}
            >
              {t('批量删除')}
            </button>
            <button
              type='button'
              className='fc-btn is-sm is-pill'
              disabled={busy}
              onClick={() => {
                setSelectionMode(false)
                setSelected(new Set())
              }}
            >
              {t('取消选择')}
            </button>
          </div>
        ) : undefined
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10, paddingBottom: 8 }}>
        {locked ? (
          <CommonCard>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <span className='fc-list-icon-well'>
                <GlyphIcon name='shield' size={18} />
              </span>
              <div style={{ minWidth: 0, flex: 1, fontSize: 14, fontWeight: 600 }}>
                {t('这些设置需要管理员会话或管理员 Key')}
              </div>
            </div>
            <button
              type='button'
              className='fc-btn is-tonal is-pill'
              onClick={() => {
                onClose()
                store.openAuth()
              }}
            >
              {t('用管理员账号登录')}
            </button>
          </CommonCard>
        ) : !ready ? (
          <CommonCard>
            {loading ? (
              <div style={{ fontSize: 13, color: 'var(--fc-text-secondary)' }}>{t('加载中…')}</div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ fontSize: 12.5, color: 'var(--fc-danger)', whiteSpace: 'pre-wrap' }}>
                  {error ? t('读取失败：{reason}', { reason: error }) : t('加载中…')}
                </div>
                <button
                  type='button'
                  className='fc-btn is-tonal is-sm is-pill'
                  disabled={loading}
                  onClick={() => void load()}
                >
                  {t('刷新')}
                </button>
              </div>
            )}
          </CommonCard>
        ) : (
          <>
            <CommonCard>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                <div style={{ fontSize: 14, fontWeight: 700 }}>{t('代理列表')}</div>
                <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>{proxySummaryText(summary)}</span>
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button
                  type='button'
                  className='fc-btn is-primary is-sm is-pill'
                  disabled={busy}
                  onClick={() => setEditor({ item: null })}
                >
                  {t('新增代理')}
                </button>
                <button
                  type='button'
                  className='fc-btn is-tonal is-sm is-pill'
                  disabled={busy}
                  onClick={() => setSettingsOpen(true)}
                >
                  {t('测试设置')}
                </button>
                <button
                  type='button'
                  className='fc-btn is-sm is-pill'
                  disabled={busy}
                  onClick={() => void syncClash()}
                >
                  {syncing ? t('同步中…') : t('同步 EasyClash')}
                </button>
                {items.length ? (
                  <button
                    type='button'
                    className={`fc-btn is-sm is-pill ${selectionMode ? 'is-tonal' : ''}`}
                    disabled={busy}
                    onClick={() => {
                      setSelectionMode(value => !value)
                      setSelected(new Set())
                    }}
                  >
                    {selectionMode ? t('取消选择') : t('批量选择')}
                  </button>
                ) : null}
              </div>
            </CommonCard>

            {error ? (
              <CommonCard>
                <div style={{ fontSize: 12.5, color: 'var(--fc-danger)', whiteSpace: 'pre-wrap' }}>
                  {t('读取失败：{reason}', { reason: error })}
                </div>
                <button
                  type='button'
                  className='fc-btn is-tonal is-sm is-pill'
                  style={{ alignSelf: 'flex-start' }}
                  disabled={loading || busy}
                  onClick={() => void load()}
                >
                  {t('刷新')}
                </button>
              </CommonCard>
            ) : null}

            {items.length ? (
              <>
                <SearchField
                  value={query}
                  onChange={setQuery}
                  placeholder={t('搜索名称 / 地址 / 端口')}
                />
                <div style={{ display: 'flex', gap: 6, overflowX: 'auto', paddingBottom: 2 }}>
                  {statusOptions.map(option => {
                    const active = status === option.id
                    return (
                      <button
                        key={option.id}
                        type='button'
                        className={`fc-chip ${active ? 'tone-primary' : ''}`}
                        style={{
                          flex: '0 0 auto',
                          border: active ? '1px solid var(--fc-primary)' : '1px solid transparent',
                          cursor: 'pointer',
                          fontFamily: 'inherit',
                        }}
                        onClick={() => setStatus(option.id)}
                      >
                        {option.label} {counts[option.id]}
                      </button>
                    )
                  })}
                </div>
                <div style={{ display: 'flex', gap: 6, overflowX: 'auto', paddingBottom: 2 }}>
                  {protocolOptions.map(option => {
                    const active = protocol === option.id
                    return (
                      <button
                        key={option.id}
                        type='button'
                        className={`fc-chip ${active ? 'tone-primary' : ''}`}
                        style={{
                          flex: '0 0 auto',
                          border: active ? '1px solid var(--fc-primary)' : '1px solid transparent',
                          cursor: 'pointer',
                          fontFamily: 'inherit',
                        }}
                        onClick={() => setProtocol(option.id)}
                      >
                        {option.label}
                      </button>
                    )
                  })}
                </div>
                {selectionMode ? (
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                    <span style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)' }}>
                      {t('已选 {n} 项', { n: selected.size })}
                    </span>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        type='button'
                        className='fc-btn is-sm is-pill'
                        disabled={busy || !shown.length}
                        onClick={() => setSelected(new Set(shown.map(item => item.id)))}
                      >
                        {t('全选（{n} 个）', { n: shown.length })}
                      </button>
                      <button
                        type='button'
                        className='fc-btn is-sm is-pill'
                        disabled={busy || !selected.size}
                        onClick={() => setSelected(new Set())}
                      >
                        {t('取消选择')}
                      </button>
                    </div>
                  </div>
                ) : null}
              </>
            ) : null}

            {!items.length ? (
              <EmptyBlock
                icon='globe'
                title={t('还没有保存的代理')}
                description={t('添加手动 HTTP / SOCKS5 地址，或同步 EasyClash 的端点，供账号与服务线路使用。')}
                action={
                  <button
                    type='button'
                    className='fc-btn is-primary is-sm is-pill'
                    onClick={() => setEditor({ item: null })}
                  >
                    {t('添加第一个代理')}
                  </button>
                }
              />
            ) : shown.length === 0 ? (
              <EmptyBlock
                icon='search'
                title={t('没有匹配当前筛选的出口')}
                action={
                  <button type='button' className='fc-btn is-tonal is-sm is-pill' onClick={clearFilters}>
                    {t('清空筛选')}
                  </button>
                }
              />
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {shown.map(item => (
                  <ProxyCard
                    key={item.id}
                    item={item}
                    testing={testing === item.id}
                    busy={busy}
                    selectionMode={selectionMode}
                    selected={selected.has(item.id)}
                    onToggleSelect={() => {
                      setSelected(prev => {
                        const next = new Set(prev)
                        if (next.has(item.id)) next.delete(item.id)
                        else next.add(item.id)
                        return next
                      })
                    }}
                    onToggleEnabled={enabled => void toggleItem(item, enabled)}
                    onTest={() => void testItem(item)}
                    onEdit={() => setEditor({ item })}
                    onDelete={() => setDeleteTarget({ mode: 'single', items: [item], skipped: 0 })}
                  />
                ))}
              </div>
            )}
          </>
        )}
      </div>

      {editor ? (
        <ProxyEditorSheet
          key={editor.item ? editor.item.id : 'new'}
          item={editor.item}
          existingItems={items}
          onClose={() => setEditor(null)}
          onSaved={data => applyPayload(data)}
          onLocked={() => setLocked(true)}
        />
      ) : null}
      {settingsOpen ? (
        <ProxySettingsSheet
          onClose={() => setSettingsOpen(false)}
          onLocked={() => setLocked(true)}
        />
      ) : null}
      {deleteTarget ? (
        <ProxyDeleteSheet
          target={deleteTarget}
          onClose={() => setDeleteTarget(null)}
          onConfirm={confirmDelete}
        />
      ) : null}
    </BottomSheet>
  )
}
