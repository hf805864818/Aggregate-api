import {
  useEffect,
  useRef,
  useState,
} from 'react'
import {
  changePanelPassword,
  fetchDebugMode,
  fetchForwardingBundle,
  fetchLogs,
  saveAutoContinue,
  saveCompatSwitch,
  saveDebugMode,
  savePrivacyQuickSettings,
  saveRetrySettings,
  saveTimeoutSettings,
  type ForwardingBundle,
  type LogEntry,
} from '../core/api'
import { probe } from '../core/client'
import { copyText, formatDateTime } from '../core/format'
import { t } from '../core/i18n'
import {
  clearLogsFiltered,
  downloadLogsText,
  fetchLogStats,
} from '../core/settings-misc-api'
import {
  countJsonlEntries,
  logsFilterActive,
  type LogStatsCounts,
} from '../core/settings-misc'
import {
  logContext,
  logSource,
  logSummary,
} from '../../../ui-shared/logs'
import {
  baseLabel,
  isPackaged,
  normalizeBase,
} from '../core/servers'
import {
  store,
  useStore,
} from '../core/store'
import {
  BottomSheet,
  CommonCard,
  CommonSwitch,
  ConnectedButtonGroup,
  EmptyBlock,
  ListGroup,
  ListItem,
  RecordCard,
  SearchField,
  SectionHeader,
  TonalChip,
} from '../ui/components'
import { GlyphIcon } from '../ui/icons'

/* ─── 1. 服务器管理抽屉 ──────────────────────────────────── */

export function ServersSheet({ onClose }: { onClose: () => void }) {
  const { server, servers } = useStore()
  const [editId, setEditId] = useState<string | undefined>(undefined)
  const [name, setName] = useState('')
  const [address, setAddress] = useState('')
  const [busy, setBusy] = useState(false)

  const handleSave = async () => {
    const normalized = normalizeBase(address)
    if (!normalized) {
      store.toast('请输入合法的 IP 或域名地址', 'danger')
      return
    }
    setBusy(true)
    try {
      const check = await probe(normalized)
      store.upsertServer({ id: editId, name: name.trim(), base: normalized }, true)
      if (check.ok) {
        store.toast(
          `已连接网关${check.version ? ` v${check.version}` : ''} (${check.latencyMs ?? 1} ms)`,
          'success',
        )
        onClose()
      } else {
        store.toast('已保存服务器，但暂未探测到响应', 'info')
      }
      setEditId(undefined)
      setName('')
      setAddress('')
    } catch (err) {
      store.toast(err instanceof Error ? err.message : '保存失败', 'danger')
    } finally {
      setBusy(false)
    }
  }

  return (
    <BottomSheet open title='网关服务器' onClose={onClose}>
      {servers.length > 0 ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <SectionHeader title='已保存的服务器' />
          {servers.map(item => {
            const active = server?.id === item.id
            return (
              <RecordCard
                key={item.id}
                onClick={() => {
                  store.selectServer(item.id)
                  store.toast(`已切换到 ${item.name || baseLabel(item.base)}`, 'success')
                  onClose()
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                  }}
                >
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div
                      style={{
                        fontSize: 15,
                        fontWeight: 700,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {item.name || baseLabel(item.base)}
                    </div>
                    <div
                      className='fc-mono'
                      style={{ fontSize: 12, color: 'var(--fc-text-secondary)', marginTop: 2 }}
                    >
                      {item.base}
                    </div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    {active ? <TonalChip tone='primary'>当前使用</TonalChip> : null}
                    <button
                      type='button'
                      className='fc-btn is-sm is-pill'
                      onClick={e => {
                        e.stopPropagation()
                        setEditId(item.id)
                        setName(item.name)
                        setAddress(item.base)
                      }}
                    >
                      编辑
                    </button>
                    {servers.length > 1 ? (
                      <button
                        type='button'
                        className='fc-btn is-danger is-sm is-pill'
                        onClick={e => {
                          e.stopPropagation()
                          store.deleteServer(item.id)
                          store.toast('已移除服务器', 'info')
                        }}
                      >
                        <GlyphIcon name='trash' size={13} />
                      </button>
                    ) : null}
                  </div>
                </div>
              </RecordCard>
            )
          })}
        </div>
      ) : null}

      <CommonCard>
        <div style={{ fontSize: 14, fontWeight: 700 }}>
          {editId ? '修改服务器地址' : '添加网关服务器'}
        </div>
        <input
          type='text'
          className='fc-input'
          value={name}
          onChange={e => setName(e.target.value)}
          placeholder='备注名称（如 家里电脑、云服务器，选填）'
        />
        <input
          type='text'
          className='fc-input fc-mono'
          value={address}
          onChange={e => setAddress(e.target.value)}
          placeholder='例如 192.168.1.10:3065 或 https://gw.example.com'
        />

        <div style={{ display: 'flex', gap: 8 }}>
          {editId ? (
            <button
              type='button'
              className='fc-btn'
              onClick={() => {
                setEditId(undefined)
                setName('')
                setAddress('')
              }}
            >
              取消编辑
            </button>
          ) : null}
          <button
            type='button'
            className='fc-btn is-primary'
            style={{ flex: 1 }}
            disabled={!address.trim() || busy}
            onClick={handleSave}
          >
            {busy ? '正在连接探测…' : editId ? '保存并重连' : '连接并保存'}
          </button>
        </div>
      </CommonCard>
    </BottomSheet>
  )
}

export { RequestsSheet } from './RequestsSheet'

/* ─── 3. 运行日志抽屉 ────────────────────────────────────── */

type LogLevelFilter = 'all' | 'info' | 'warn' | 'error'

export function LogsSheet({ onClose }: { onClose: () => void }) {
  const [level, setLevel] = useState<LogLevelFilter>('all')
  const [keyword, setKeyword] = useState('')
  const [logs, setLogs] = useState<LogEntry[]>([])
  const [matched, setMatched] = useState<number | null>(null)
  const [stats, setStats] = useState<LogStatsCounts | null>(null)
  const [debugMode, setDebugMode] = useState(false)
  const [loading, setLoading] = useState(false)
  const [busyAction, setBusyAction] = useState<'export' | 'clear' | null>(null)
  const [exportResult, setExportResult] = useState<{
    filename: string
    count: number
    text: string
  } | null>(null)
  const [error, setError] = useState('')
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  const load = async (lvl: LogLevelFilter = level, kw: string = keyword) => {
    setLoading(true)
    try {
      const page = await fetchLogs({ level: lvl, keyword: kw, limit: 60 })
      if (!alive.current) return
      const entries = page.entries || []
      setLogs(entries)
      setMatched(
        typeof page.matched === 'number'
          ? page.matched
          : typeof page.total === 'number'
            ? page.total
            : entries.length,
      )
      setError('')
    } catch (err) {
      if (alive.current) setError(err instanceof Error ? err.message : t('加载失败'))
    } finally {
      if (alive.current) setLoading(false)
    }
  }

  const loadStats = async () => {
    try {
      const next = await fetchLogStats()
      if (alive.current) setStats(next)
    } catch {
      /* 统计失败不影响列表 */
    }
  }

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void load(level, keyword)
    }, keyword.trim() ? 300 : 0)
    return () => window.clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [level, keyword])

  useEffect(() => {
    void loadStats()
    fetchDebugMode()
      .then(res => {
        if (alive.current) setDebugMode(Boolean(res.debugMode))
      })
      .catch(() => {})
  }, [])

  const triggerBrowserDownload = (filename: string, text: string) => {
    const blob = new Blob([text], { type: 'application/x-ndjson;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = filename
    document.body.appendChild(link)
    link.click()
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  const handleExport = async () => {
    if (busyAction) return
    setBusyAction('export')
    try {
      const res = await downloadLogsText({ level, keyword })
      const count = countJsonlEntries(res.text)
      if (count === 0) {
        store.toast(t('暂无日志可导出'), 'info')
        return
      }
      if (!alive.current) return
      setExportResult({ filename: res.filename, count, text: res.text })
      if (!isPackaged()) triggerBrowserDownload(res.filename, res.text)
      store.toast(
        t('已导出 {count} 条日志：{filename}', { count, filename: res.filename }),
        'success',
      )
    } catch (err) {
      store.toast(err instanceof Error ? err.message : t('导出失败'), 'danger')
    } finally {
      if (alive.current) setBusyAction(null)
    }
  }

  const handleClear = async () => {
    if (busyAction) return
    const active = logsFilterActive(level, keyword)
    const count = matched ?? logs.length
    const message = active
      ? t('确定清空当前筛选出的 {count} 条日志？清空后无法恢复。', { count })
      : t('确定清空全部 {count} 条运行日志？清空后无法恢复。', { count })
    if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
      if (!window.confirm(message)) return
    }
    setBusyAction('clear')
    try {
      await clearLogsFiltered({ level, keyword })
      if (!alive.current) return
      setLogs([])
      setMatched(0)
      setExportResult(null)
      store.toast(t('运行日志已清空'), 'success')
      await Promise.all([load(level, keyword), loadStats()])
    } catch (err) {
      store.toast(err instanceof Error ? err.message : t('清理失败'), 'danger')
    } finally {
      if (alive.current) setBusyAction(null)
    }
  }

  const levelOptions: ReadonlyArray<{ id: LogLevelFilter; label: string }> = [
    { id: 'all', label: t('全部') },
    { id: 'info', label: 'INFO' },
    { id: 'warn', label: 'WARN' },
    { id: 'error', label: 'ERROR' },
  ]
  const filterActive = logsFilterActive(level, keyword)

  return (
    <BottomSheet
      open
      title={t('运行日志')}
      onClose={onClose}
      fixedHeader={
        <>
          <ListGroup>
            <ListItem
              icon='terminal'
              title={t('调试日志模式 (Debug)')}
              subtitle={t('输出详细的协议转换与上游交互日志')}
              trailing={
                <CommonSwitch
                  checked={debugMode}
                  onChange={async next => {
                    setDebugMode(next)
                    try {
                      await saveDebugMode(next)
                      store.toast(
                        next ? t('已开启调试日志') : t('已关闭调试日志'),
                        'success',
                      )
                    } catch (err) {
                      setDebugMode(!next)
                      store.toast(err instanceof Error ? err.message : t('保存失败'), 'danger')
                    }
                  }}
                />
              }
            />
          </ListGroup>
          <SearchField
            inSheet
            value={keyword}
            onChange={setKeyword}
            placeholder={t('搜索日志内容…')}
          />
          <ConnectedButtonGroup options={levelOptions} value={level} onChange={setLevel} />
          {stats || matched !== null ? (
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                gap: 8,
                flexWrap: 'wrap',
                fontSize: 11.5,
                color: 'var(--fc-text-tertiary)',
              }}
            >
              {stats ? (
                <span>
                  {t('共 {total} 条 · 错误 {error} · 警告 {warn} · 调试 {debug}', {
                    total: stats.total,
                    error: stats.error,
                    warn: stats.warn,
                    debug: stats.debug,
                  })}
                </span>
              ) : null}
              {matched !== null ? (
                <span>
                  {filterActive
                    ? t('当前筛选命中 {count} 条', { count: matched })
                    : t('当前 {count} 条', { count: matched })}
                </span>
              ) : null}
            </div>
          ) : null}
          {exportResult ? (
            <CommonCard>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  flexWrap: 'wrap',
                }}
              >
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ fontSize: 13, fontWeight: 600 }}>
                    {t('已导出 {count} 条日志', { count: exportResult.count })}
                  </div>
                  <div
                    className='fc-mono'
                    style={{
                      fontSize: 11.5,
                      color: 'var(--fc-text-tertiary)',
                      wordBreak: 'break-all',
                    }}
                  >
                    {exportResult.filename}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <button
                    type='button'
                    className='fc-btn is-tonal is-sm is-pill'
                    onClick={() => {
                      void copyText(exportResult.text).then(ok => {
                        store.toast(
                          ok
                            ? t('已复制全部日志')
                            : t('复制失败，请手动选择复制'),
                          ok ? 'success' : 'danger',
                        )
                      })
                    }}
                  >
                    {t('复制全部')}
                  </button>
                  {!isPackaged() ? (
                    <button
                      type='button'
                      className='fc-btn is-tonal is-sm is-pill'
                      onClick={() =>
                        triggerBrowserDownload(exportResult.filename, exportResult.text)
                      }
                    >
                      {t('下载文件')}
                    </button>
                  ) : typeof navigator !== 'undefined' &&
                    typeof navigator.share === 'function' ? (
                    <button
                      type='button'
                      className='fc-btn is-tonal is-sm is-pill'
                      onClick={() => {
                        void navigator
                          .share({ title: exportResult.filename, text: exportResult.text })
                          .catch(() => {})
                      }}
                    >
                      {t('分享')}
                    </button>
                  ) : null}
                  <button
                    type='button'
                    className='fc-btn is-sm is-pill'
                    onClick={() => setExportResult(null)}
                  >
                    {t('关闭')}
                  </button>
                </div>
              </div>
            </CommonCard>
          ) : null}
        </>
      }
      actions={
        <>
          <button
            type='button'
            className='fc-btn is-sm is-pill'
            disabled={loading}
            onClick={() => void load()}
          >
            {t('刷新')}
          </button>
          <button
            type='button'
            className='fc-btn is-tonal is-sm is-pill'
            disabled={busyAction !== null}
            onClick={() => void handleExport()}
          >
            {busyAction === 'export' ? t('导出中…') : t('导出当前筛选')}
          </button>
          {logs.length > 0 || matched !== null || filterActive ? (
            <button
              type='button'
              className='fc-btn is-danger is-sm is-pill'
              disabled={busyAction !== null}
              onClick={() => void handleClear()}
            >
              {busyAction === 'clear' ? t('清空中…') : filterActive ? t('清空当前筛选') : t('清空')}
            </button>
          ) : null}
        </>
      }
    >
      {error ? (
        <div style={{ fontSize: 12.5, color: 'var(--fc-danger)', display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <span>{error}</span>
          <button type='button' className='fc-btn is-sm is-pill' onClick={() => void load()}>
            {t('重试')}
          </button>
        </div>
      ) : null}
      {logs.length === 0 ? (
        <EmptyBlock icon='terminal' title={t('暂无运行日志')} />
      ) : (
        logs.map((entry, idx) => {
          const lvl = (entry.level || 'info').toLowerCase()
          const tone =
            lvl === 'error' ? 'danger' : lvl === 'warn' || lvl === 'warning' ? 'warning' : 'neutral'
          const source = logSource(entry, t)
          const summary = logSummary(entry, t)
          const context = logContext(entry, t)
          return (
            <RecordCard key={`${entry.id ?? entry.ts}-${idx}`}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                  <TonalChip tone={tone}>{(entry.level || 'INFO').toUpperCase()}</TonalChip>
                  {source && source !== '—' ? (
                    <span
                      style={{
                        fontSize: 11.5,
                        color: 'var(--fc-text-secondary)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {source}
                    </span>
                  ) : null}
                </div>
                <span className='fc-mono' style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', flexShrink: 0 }}>
                  {formatDateTime(entry.ts)}
                </span>
              </div>
              <div
                style={{
                  fontSize: 13,
                  color: 'var(--fc-text)',
                  wordBreak: 'break-word',
                  whiteSpace: 'pre-wrap',
                }}
              >
                {summary}
              </div>
              {context ? (
                <div
                  style={{
                    fontSize: 11.5,
                    lineHeight: 1.45,
                    color: 'var(--fc-text-tertiary)',
                    wordBreak: 'break-word',
                  }}
                >
                  {context}
                </div>
              ) : null}
            </RecordCard>
          )
        })
      )}
    </BottomSheet>
  )
}

/* ─── 4. 转发与超时参数抽屉 ──────────────────────────────── */

export function ForwardingConfigSheet({ onClose }: { onClose: () => void }) {
  const [bundle, setBundle] = useState<ForwardingBundle | null>(null)
  const [retryCount, setRetryCount] = useState('2')
  const [crossRetryCount, setCrossRetryCount] = useState('1')
  const [connectTimeout, setConnectTimeout] = useState('15')
  const [streamIdleTimeout, setStreamIdleTimeout] = useState('120')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    fetchForwardingBundle()
      .then(b => {
        setBundle(b)
        if (b.retry.retryCount !== undefined) setRetryCount(String(b.retry.retryCount))
        if (b.retry.retryCrossProviderCount !== undefined) {
          setCrossRetryCount(String(b.retry.retryCrossProviderCount))
        }
        if (b.timeouts.connectTimeoutSeconds !== undefined) {
          setConnectTimeout(String(b.timeouts.connectTimeoutSeconds))
        }
        if (b.timeouts.streamIdleTimeoutSeconds !== undefined) {
          setStreamIdleTimeout(String(b.timeouts.streamIdleTimeoutSeconds))
        }
      })
      .catch(() => {})
  }, [])

  const handleSaveNumbers = async () => {
    if (busy) return
    setBusy(true)
    try {
      await Promise.all([
        saveRetrySettings({
          retryCount: Math.max(0, Number(retryCount) || 0),
          retryCrossProviderCount: Math.max(0, Number(crossRetryCount) || 0),
        }),
        saveTimeoutSettings({
          connectTimeoutSeconds: Math.max(1, Number(connectTimeout) || 15),
          streamIdleTimeoutSeconds: Math.max(5, Number(streamIdleTimeout) || 120),
        }),
      ])
      store.toast('已保存重试与超时设置', 'success')
    } catch (err) {
      store.toast(err instanceof Error ? err.message : '保存失败', 'danger')
    } finally {
      setBusy(false)
    }
  }

  return (
    <BottomSheet
      open
      title='转发与超时参数'
      onClose={onClose}
      footer={
        <button
          type='button'
          className='fc-btn is-primary'
          style={{ width: '100%' }}
          disabled={busy}
          onClick={handleSaveNumbers}
        >
          {busy ? '保存中…' : '保存重试与超时数值'}
        </button>
      }
    >
      <SectionHeader title='重试与超时（秒）' />
      <CommonCard>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <div>
            <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>同提供商重试次数</span>
            <input
              type='number'
              className='fc-input'
              value={retryCount}
              onChange={e => setRetryCount(e.target.value)}
            />
          </div>
          <div>
            <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>跨提供商重试次数</span>
            <input
              type='number'
              className='fc-input'
              value={crossRetryCount}
              onChange={e => setCrossRetryCount(e.target.value)}
            />
          </div>
          <div>
            <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>连接超时 (秒)</span>
            <input
              type='number'
              className='fc-input'
              value={connectTimeout}
              onChange={e => setConnectTimeout(e.target.value)}
            />
          </div>
          <div>
            <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>流式空闲超时 (秒)</span>
            <input
              type='number'
              className='fc-input'
              value={streamIdleTimeout}
              onChange={e => setStreamIdleTimeout(e.target.value)}
            />
          </div>
        </div>
      </CommonCard>

      <SectionHeader title='协议兼容开关' />
      <ListGroup>
        <ListItem
          icon='bolt'
          title='截断自动续写'
          subtitle='上游输出因长度中断时自动发起续写拼接'
          trailing={
            <CommonSwitch
              checked={Boolean(bundle?.autoContinue?.autoContinue)}
              onChange={async next => {
                const prev = bundle
                setBundle(cur =>
                  cur ? { ...cur, autoContinue: { ...cur.autoContinue, autoContinue: next } } : cur,
                )
                try {
                  await saveAutoContinue({ autoContinue: next })
                  store.toast('已更新自动续写', 'success')
                } catch (err) {
                  setBundle(prev)
                  store.toast(err instanceof Error ? err.message : '保存失败', 'danger')
                }
              }}
            />
          }
        />
        <ListItem
          icon='sliders'
          title='关键词替换'
          subtitle='按词表替换或删除出站请求中的指定文本与表头'
          trailing={
            <CommonSwitch
              checked={Boolean(bundle?.sanitize)}
              onChange={async next => {
                const prev = bundle
                setBundle(cur => (cur ? { ...cur, sanitize: next } : cur))
                try {
                  await saveCompatSwitch('sanitize', next)
                  store.toast('已更新关键词替换', 'success')
                } catch (err) {
                  setBundle(prev)
                  store.toast(err instanceof Error ? err.message : '保存失败', 'danger')
                }
              }}
            />
          }
        />
        <ListItem
          icon='shield'
          title='隐私脱敏'
          subtitle='转发前遮罩密钥、钱包与个人隐私并在响应时还原（配置不参与云同步）'
          trailing={
            <CommonSwitch
              checked={Boolean(bundle?.privacyEnabled)}
              onChange={async next => {
                const prev = bundle
                setBundle(cur => (cur ? { ...cur, privacyEnabled: next } : cur))
                try {
                  const res = await savePrivacyQuickSettings({
                    enabled: next,
                    revision: prev?.privacyRevision || undefined,
                  })
                  setBundle(cur =>
                    cur
                      ? {
                          ...cur,
                          privacyEnabled: res.enabled ?? next,
                          privacyEphemeral: res.ephemeralPlaceholders ?? cur.privacyEphemeral,
                          privacyRevision: res.revision ?? cur.privacyRevision,
                        }
                      : cur,
                  )
                  store.toast('已更新隐私脱敏', 'success')
                } catch (err) {
                  const latest = await fetchForwardingBundle().catch(() => prev)
                  if (latest) setBundle(latest)
                  store.toast(err instanceof Error ? err.message : '更新隐私脱敏失败', 'danger')
                }
              }}
            />
          }
        />
        {bundle?.privacyEnabled ? (
          <ListItem
            icon='shield'
            title='每次请求随机隐藏占位符类型'
            subtitle='隐私更强但会降低提示词缓存，且不支持引用上游历史会话'
            trailing={
              <CommonSwitch
                checked={Boolean(bundle?.privacyEphemeral)}
                onChange={async next => {
                  const prev = bundle
                  setBundle(cur => (cur ? { ...cur, privacyEphemeral: next } : cur))
                  try {
                    const res = await savePrivacyQuickSettings({
                      ephemeralPlaceholders: next,
                      revision: prev?.privacyRevision || undefined,
                    })
                    setBundle(cur =>
                      cur
                        ? {
                            ...cur,
                            privacyEphemeral: res.ephemeralPlaceholders ?? next,
                            privacyRevision: res.revision ?? cur.privacyRevision,
                          }
                        : cur,
                    )
                    store.toast('已更新占位符策略', 'success')
                  } catch (err) {
                    const latest = await fetchForwardingBundle().catch(() => prev)
                    if (latest) setBundle(latest)
                    store.toast(err instanceof Error ? err.message : '更新占位符策略失败', 'danger')
                  }
                }}
              />
            }
          />
        ) : null}
        <ListItem
          icon='sliders'
          title='Developer 角色自动降级'
          subtitle='将 developer 角色转为 system 兼容更多上游'
          trailing={
            <CommonSwitch
              checked={Boolean(bundle?.developerRoleCompat)}
              onChange={async next => {
                const prev = bundle
                setBundle(cur => (cur ? { ...cur, developerRoleCompat: next } : cur))
                try {
                  await saveCompatSwitch('developer-role-compat', next)
                  store.toast('已更新角色兼容', 'success')
                } catch (err) {
                  setBundle(prev)
                  store.toast(err instanceof Error ? err.message : '保存失败', 'danger')
                }
              }}
            />
          }
        />
        <ListItem
          icon='globe'
          title='允许浏览器跨域 (CORS)'
          subtitle='允许外部网页前端直连网关 /v1 接口'
          trailing={
            <CommonSwitch
              checked={Boolean(bundle?.corsEnabled)}
              onChange={async next => {
                const prev = bundle
                setBundle(cur => (cur ? { ...cur, corsEnabled: next } : cur))
                try {
                  await saveCompatSwitch('cors', next)
                  store.toast('已更新 CORS 设置', 'success')
                } catch (err) {
                  setBundle(prev)
                  store.toast(err instanceof Error ? err.message : '保存失败', 'danger')
                }
              }}
            />
          }
        />
      </ListGroup>
    </BottomSheet>
  )
}

/* ─── 5. 修改管理员密码抽屉 ──────────────────────────────── */

export function PasswordSheet({ onClose }: { onClose: () => void }) {
  const [oldPassword, setOldPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [busy, setBusy] = useState(false)

  const handleSubmit = async () => {
    if (!oldPassword || !newPassword) return
    if (newPassword.length < 8) {
      store.toast('新密码长度至少 8 位', 'danger')
      return
    }
    if (newPassword !== confirmPassword) {
      store.toast('两次输入的新密码不一致', 'danger')
      return
    }
    setBusy(true)
    try {
      await changePanelPassword(oldPassword, newPassword)
      store.toast('管理员密码已更新', 'success')
      onClose()
    } catch (err) {
      store.toast(err instanceof Error ? err.message : '修改密码失败', 'danger')
    } finally {
      setBusy(false)
    }
  }

  return (
    <BottomSheet
      open
      title='修改管理员密码'
      onClose={onClose}
      footer={
        <button
          type='button'
          className='fc-btn is-primary'
          style={{ width: '100%' }}
          disabled={!oldPassword || !newPassword || !confirmPassword || busy}
          onClick={handleSubmit}
        >
          {busy ? '提交中…' : '确认修改密码'}
        </button>
      }
    >
      <CommonCard>
        <input
          type='password'
          className='fc-input'
          value={oldPassword}
          onChange={e => setOldPassword(e.target.value)}
          placeholder='当前管理员密码'
        />
        <input
          type='password'
          className='fc-input'
          value={newPassword}
          onChange={e => setNewPassword(e.target.value)}
          placeholder='新密码（至少 8 位）'
        />
        <input
          type='password'
          className='fc-input'
          value={confirmPassword}
          onChange={e => setConfirmPassword(e.target.value)}
          placeholder='再次确认新密码'
        />
      </CommonCard>
    </BottomSheet>
  )
}
