import {
  useEffect,
  useRef,
  useState,
} from 'react'
import {
  changePanelPassword,
  clearLogsWithQuery,
  fetchDebugMode,
  fetchForwardingBundle,
  fetchQueueSettings,
  fetchLogs,
  fetchLogsByQuery,
  saveAutoContinue,
  saveCompatSwitch,
  saveDebugMode,
  type DebugModeLevel,
  savePrivacyQuickSettings,
  saveQueueSettings,
  saveRetrySettings,
  saveTimeoutSettings,
  type ForwardingBundle,
  type LogEntry,
} from '../core/api'
import { probe } from '../core/client'
import {
  copyText,
  formatCompact,
  formatDateTime,
  formatDuration,
  providerDisplayName,
  syncProviderLabels,
} from '../core/format'
import { formatCost, pricingSourceLabel, syncPricingDisplay, usePricingDisplay } from '../core/pricing'
import {
  QUEUE_FIELDS,
  RETRY_FIELDS,
  TIMEOUT_FIELDS,
  draftsFromValues,
  formatNumericError,
  initialDrafts,
  normalizeBoundedSettings,
  validateBoundedDrafts,
  type BoundedField,
} from '../core/gateway-settings'
import { t } from '../core/i18n'
import {
  downloadLogsText,
  fetchLogStats,
} from '../core/settings-misc-api'
import {
  countJsonlEntries,
  type LogStatsCounts,
} from '../core/settings-misc'
import {
  logContext,
  logSource,
  logSummary,
} from '../../../ui-shared/logs'
import {
  apiBase,
  baseLabel,
  isPackaged,
  normalizeEntryPath,
  parseServerInput,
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
import { useConfirm } from '../ui/confirm-dialog'
import { InsecureHttpNotice } from '../ui/security-notice'
import {
  LOG_TIME_PRESETS,
  activeLogFilterCount,
  buildLogQuery,
  clearLogQuery,
  hasServerLogFilters,
  readLogFilters,
  resolveLogTimeRange,
  saveLogFilters,
  type LogFilterState,
  type LogLevelFilter,
  type LogTimePreset,
} from '../core/log-filters'

/* ─── 1. 服务器管理抽屉 ──────────────────────────────────── */

export function ServersSheet({ onClose }: { onClose: () => void }) {
  const { server, servers } = useStore()
  const [editId, setEditId] = useState<string | undefined>(undefined)
  const [name, setName] = useState('')
  const [address, setAddress] = useState('')
  const [entryPath, setEntryPath] = useState('')
  const [busy, setBusy] = useState(false)

  const handleSave = async () => {
    const parsed = parseServerInput(address, entryPath)
    if (!parsed) {
      store.toast('请输入合法的 IP 或域名地址', 'danger')
      return
    }
    setBusy(true)
    try {
      const check = await probe(parsed.base)
      store.upsertServer(
        { id: editId, name: name.trim(), base: parsed.base, entryPath: parsed.entryPath || undefined },
        true,
      )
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
      setEntryPath('')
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
                      {item.entryPath ? `${item.base}/${normalizeEntryPath(item.entryPath)}` : item.base}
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
                        setEntryPath(item.entryPath || '')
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
        <input
          type='text'
          className='fc-input fc-mono'
          value={entryPath}
          onChange={e => setEntryPath(e.target.value)}
          placeholder='安全入口（选填，若服务器已启用则填写）'
          autoCapitalize='off'
          autoCorrect='off'
        />
        <InsecureHttpNotice base={address} />

        <div style={{ display: 'flex', gap: 8 }}>
          {editId ? (
            <button
              type='button'
              className='fc-btn'
              onClick={() => {
                setEditId(undefined)
                setName('')
                setAddress('')
                setEntryPath('')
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

const LOG_LEVELS: ReadonlyArray<{ id: LogLevelFilter; label: string }> = [
  { id: 'all', label: '全部级别' },
  { id: 'info', label: '信息及以上' },
  { id: 'warn', label: '警告及以上' },
  { id: 'error', label: '仅错误' },
]

const DEBUG_MODE_CHOICES: Array<{ id: DebugModeLevel; label: string }> = [
  { id: 'off', label: '关闭' },
  { id: 'errors_only', label: '仅错误' },
  { id: 'all', label: '全部' },
]

const LOG_TIME_LABELS: Record<LogTimePreset, string> = {
  today: '今天',
  yesterday: '昨天',
  '7': '7 天',
  '30': '30 天',
  month: '本月',
  all: '全部',
  custom: '自定义',
}

export function LogsSheet({ onClose }: { onClose: () => void }) {
  const [filters, setFilters] = useState<LogFilterState>(() => readLogFilters())
  const [logs, setLogs] = useState<LogEntry[]>([])
  const [matched, setMatched] = useState<number | null>(null)
  const [stats, setStats] = useState<LogStatsCounts | null>(null)
  const [debugMode, setDebugMode] = useState<DebugModeLevel>('off')
  const [loading, setLoading] = useState(false)
  const [busyAction, setBusyAction] = useState<'export' | 'clear' | null>(null)
  const [exportResult, setExportResult] = useState<{
    filename: string
    count: number
    text: string
  } | null>(null)
  const [error, setError] = useState('')
  const alive = useRef(true)
  const { confirm, dialog: confirmDialog } = useConfirm()


  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  const load = async (next: LogFilterState = filters) => {
    setLoading(true)
    setError('')
    try {
      const page = await fetchLogsByQuery(buildLogQuery(next, { limit: 60 }))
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
    } catch (err) {
      if (alive.current) setError(err instanceof Error ? err.message : String(err))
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
    saveLogFilters(filters)
    const timer = window.setTimeout(
      () => {
        void load(filters)
      },
      filters.keyword.trim() ? 300 : 0,
    )
    return () => window.clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filters])

  useEffect(() => {
    void loadStats()
    fetchDebugMode()
      .then(res => {
        if (!alive.current) return
        if (res.mode === 'off' || res.mode === 'errors_only' || res.mode === 'all') {
          setDebugMode(res.mode)
        } else {
          setDebugMode(res.debugMode ? 'all' : 'off')
        }
      })
      .catch(() => {})
  }, [])

  const patchFilters = (patch: Partial<LogFilterState>) => {
    setFilters(prev => ({ ...prev, ...patch }))
  }

  const resetFilters = () => {
    setFilters({ ...readLogFilters(), level: 'all', keyword: '', preset: 'all', customStart: '', customEnd: '' })
  }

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

  const filteredExportQuery = (): string => {
    const query = new URLSearchParams()
    if (filters.level && filters.level !== 'all') query.set('level', filters.level)
    const keyword = filters.keyword.trim()
    if (keyword) query.set('keyword', keyword)
    const range = resolveLogTimeRange(filters.preset, filters.customStart, filters.customEnd)
    if (range.start !== undefined) query.set('start', String(range.start))
    if (range.end !== undefined) query.set('end', String(range.end))
    return query.toString()
  }

  const handleExport = async () => {
    if (busyAction) return
    const allowed = await confirm({
      title: t('导出运行日志？'),
      message: t('日志可能包含账号名、API Key、请求内容等敏感信息，请勿外传或公开分享。'),
      confirmLabel: t('导出'),
      danger: true,
    })
    if (!allowed) return
    setBusyAction('export')
    try {
      const res = await downloadLogsText({
        level: filters.level,
        keyword: filters.keyword,
        query: filteredExportQuery(),
      })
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
    const active = hasServerLogFilters(filters)
    const count = matched ?? logs.length
    const message = active
      ? t('确定清空当前筛选出的 {count} 条日志？清空后无法恢复。', { count })
      : t('确定清空全部 {count} 条运行日志？清空后无法恢复。', { count })
    const allowed = await confirm({
      title: active ? t('清空当前筛选的日志？') : t('清空全部运行日志？'),
      message,
      confirmLabel: t('清空'),
      danger: true,
    })
    if (!allowed) return
    setBusyAction('clear')
    try {
      await clearLogsWithQuery(clearLogQuery(filters))
      if (!alive.current) return
      setLogs([])
      setMatched(0)
      setExportResult(null)
      store.toast(active ? t('已清空当前筛选的日志') : t('运行日志已清空'), 'success')
      await Promise.all([load(filters), loadStats()])
    } catch (err) {
      store.toast(err instanceof Error ? err.message : t('清理失败'), 'danger')
    } finally {
      if (alive.current) setBusyAction(null)
    }
  }

  const activeCount = activeLogFilterCount(filters)
  const hasFilter = activeCount > 0

  const handleCopyExport = async () => {
    if (!exportResult) return
    const allowed = await confirm({
      title: t('复制全部日志？'),
      message: t('日志可能包含账号名、API Key、请求内容等敏感信息，复制后会进入系统剪贴板，请勿外传。'),
      confirmLabel: t('复制全部'),
      danger: true,
    })
    if (!allowed) return
    const ok = await copyText(exportResult.text)
    store.toast(
      ok ? t('已复制全部日志') : t('复制失败，请手动选择复制'),
      ok ? 'success' : 'danger',
    )
  }

  const handleShareExport = async () => {
    if (!exportResult) return
    const allowed = await confirm({
      title: t('分享运行日志？'),
      message: t('日志可能包含账号名、API Key、请求内容等敏感信息，请勿外传或公开分享。'),
      confirmLabel: t('分享'),
      danger: true,
    })
    if (!allowed) return
    if (
      typeof navigator === 'undefined' ||
      typeof navigator.share !== 'function' ||
      typeof File === 'undefined'
    ) {
      store.toast(t('当前设备不支持文件分享，已取消分享日志全文'), 'info')
      return
    }
    const file = new File([exportResult.text], exportResult.filename, {
      type: 'application/x-ndjson;charset=utf-8',
    })
    try {
      if (typeof navigator.canShare === 'function' && !navigator.canShare({ files: [file] })) {
        store.toast(t('当前设备不支持文件分享，已取消分享日志全文'), 'info')
        return
      }
      await navigator.share({ files: [file], title: exportResult.filename })
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        store.toast(t('当前设备不支持文件分享，已取消分享日志全文'), 'info')
      }
    }
  }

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
              title={t('调试模式')}
              subtitle={
                debugMode === 'errors_only'
                  ? t('仅记录真实错误尝试的原始报文，正常请求不落盘')
                  : debugMode === 'all'
                    ? t('记录全部请求的上下游原始报文与详细日志')
                    : t('关闭，不保存原始报文')
              }
            />
          </ListGroup>
          <ConnectedButtonGroup
            options={DEBUG_MODE_CHOICES}
            value={debugMode}
            onChange={async next => {
              const prev = debugMode
              setDebugMode(next)
              try {
                await saveDebugMode(next)
                store.toast(
                  next === 'all'
                    ? t('调试模式已设为「全部」')
                    : next === 'errors_only'
                      ? t('调试模式已设为「仅错误」')
                      : t('调试模式已关闭'),
                  'success',
                )
              } catch (err) {
                setDebugMode(prev)
                store.toast(err instanceof Error ? err.message : t('保存失败'), 'danger')
              }
            }}
          />
          <SearchField
            value={filters.keyword}
            onChange={keyword => patchFilters({ keyword })}
            placeholder={t('搜索插件、消息、提供商或账号…')}
            inSheet
          />
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }} role='group' aria-label={t('按最低级别筛选')}>
            {LOG_LEVELS.map(item => (
              <button
                key={item.id}
                type='button'
                className={`fc-btn is-sm is-pill ${filters.level === item.id ? 'is-primary' : ''}`}
                aria-pressed={filters.level === item.id}
                onClick={() => patchFilters({ level: item.id })}
              >
                {t(item.label)}
              </button>
            ))}
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--fc-text-secondary)' }}>
                {t('时间范围')}
              </span>
              {hasFilter ? (
                <button
                  type='button'
                  className='fc-btn is-sm is-pill'
                  onClick={resetFilters}
                >
                  {t('清除筛选')}
                </button>
              ) : null}
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }} role='group' aria-label={t('事件日志时间范围')}>
              {LOG_TIME_PRESETS.map(preset => (
                <button
                  key={preset}
                  type='button'
                  className={`fc-btn is-sm is-pill ${filters.preset === preset ? 'is-primary' : ''}`}
                  aria-pressed={filters.preset === preset}
                  onClick={() => patchFilters({ preset })}
                >
                  {t(LOG_TIME_LABELS[preset])}
                </button>
              ))}
            </div>
            {filters.preset === 'custom' ? (
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                  <span style={{ fontSize: 11, color: 'var(--fc-text-tertiary)' }}>{t('开始日期')}</span>
                  <input
                    type='date'
                    className='fc-input'
                    value={filters.customStart}
                    onChange={event => patchFilters({ customStart: event.target.value })}
                  />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                  <span style={{ fontSize: 11, color: 'var(--fc-text-tertiary)' }}>{t('结束日期')}</span>
                  <input
                    type='date'
                    className='fc-input'
                    value={filters.customEnd}
                    onChange={event => patchFilters({ customEnd: event.target.value })}
                  />
                </label>
              </div>
            ) : null}
          </div>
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
                  {hasFilter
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
                  <div style={{ fontSize: 11.5, lineHeight: 1.45, color: 'var(--fc-warning)' }}>
                    {t('日志可能包含账号名、API Key、请求内容等敏感信息，请勿外传或公开分享。')}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <button
                    type='button'
                    className='fc-btn is-tonal is-sm is-pill'
                    onClick={() => void handleCopyExport()}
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
                      onClick={() => void handleShareExport()}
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
            onClick={() => {
              void load(filters)
              void loadStats()
            }}
          >
            {loading ? t('读取中…') : t('刷新')}
          </button>
          <button
            type='button'
            className='fc-btn is-tonal is-sm is-pill'
            disabled={busyAction !== null}
            onClick={() => void handleExport()}
          >
            {busyAction === 'export' ? t('导出中…') : t('导出当前筛选')}
          </button>
          {logs.length > 0 || matched !== null || hasFilter ? (
            <button
              type='button'
              className='fc-btn is-danger is-sm is-pill'
              disabled={busyAction !== null}
              onClick={() => void handleClear()}
            >
              {busyAction === 'clear' ? t('清空中…') : hasFilter ? t('清空当前筛选') : t('清空')}
            </button>
          ) : null}
        </>
      }
    >
      {error ? (
        <div role='status' style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, fontSize: 12.5, color: 'var(--fc-danger)' }}>
          <span style={{ wordBreak: 'break-word' }}>{t('读取日志失败')}: {error}</span>
          <button type='button' className='fc-btn is-sm is-pill' onClick={() => void load(filters)}>
            {t('重试')}
          </button>
        </div>
      ) : null}
      {logs.length === 0 ? (
        <EmptyBlock
          icon='terminal'
          title={loading ? t('正在加载日志…') : hasFilter ? t('没有符合筛选条件的日志') : t('暂无日志')}
        />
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
      {confirmDialog}
    </BottomSheet>
  )
}

/* ─── 4. 转发与超时参数抽屉 ──────────────────────────────── */

function forwardingFieldLabel(key: string): string {
  switch (key) {
    case 'retryCount':
      return t('同一账号重试次数')
    case 'retryCrossProviderCount':
      return t('切换账号重试次数')
    case 'retryIntervalSeconds':
      return t('重试间隔')
    case 'connectTimeoutSeconds':
      return t('连接中超时')
    case 'headersTimeoutSeconds':
      return t('等待响应超时')
    case 'streamIdleTimeoutSeconds':
      return t('流式响应空闲超时')
    case 'bodyTimeoutSeconds':
      return t('非流式响应超时')
    case 'queueMaxWaits':
      return t('排队等待次数')
    case 'queueWaitSeconds':
      return t('排队等待秒数')
    default:
      return key
  }
}

function forwardingFieldUnit(key: string): string {
  if (key === 'retryCount' || key === 'retryCrossProviderCount' || key === 'queueMaxWaits') {
    return t('次')
  }
  return t('秒')
}

function forwardingFieldHint(key: string): string {
  switch (key) {
    case 'retryCount':
      return t(
        '在同一个账号上原地重发几次（不含首发；整条请求共用一份，用完后换来的账号只发一次就继续换）。可填 0–10，0 表示失败立即换号。',
      )
    case 'retryCrossProviderCount':
      return t(
        '失败后最多再换几个账号试（填 N = 最多换 N 个，首发那个不算）。换到同一家名下另一个账号、或换到另一家，都各算一次；换满仍失败就返回错误。可填 0–100，0 表示失败立即报错。',
      )
    case 'retryIntervalSeconds':
      return t('两次重试之间的等待时间，两项共用，可填 0–300 秒。')
    case 'connectTimeoutSeconds':
      return t('建立上游 TCP/TLS 连接或代理隧道的最大等待时间（秒），默认 30 秒，范围 1~3600。')
    case 'headersTimeoutSeconds':
      return t('请求发出后等待上游响应头的最大时间（秒），默认 300 秒，范围 1~3600。')
    case 'streamIdleTimeoutSeconds':
      return t('流式响应相邻数据之间允许的最大空闲时间（秒），收到新数据后重新计时，默认 300 秒，范围 1~3600。')
    case 'bodyTimeoutSeconds':
      return t('读取完整非流式响应体允许的最大时间（秒），默认 300 秒，范围 1~3600。')
    case 'queueMaxWaits':
      return t(
        '上游模型繁忙时会先排队（回一句「建议 N 秒后再来」）：网关等一会儿再发同一请求，最多等几次。默认 2 次，可填 0–10；填 0 表示不等待，排队直接返回 503 并说明「不是登录态或额度问题」。',
      )
    default:
      return t(
        '每次等待的时长，默认 0 = 跟随上游建议（实测 9~30 秒，上游没给建议时用 15 秒）。可填 0–120 秒强制一个固定时长。',
      )
  }
}

function ForwardingNumberField({
  field,
  drafts,
  disabled,
  onChange,
}: {
  field: BoundedField
  drafts: Record<string, string>
  disabled: boolean
  onChange: (key: string, value: string) => void
}) {
  const label = forwardingFieldLabel(field.key)
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <span style={{ flex: 1, fontSize: 12.5, color: 'var(--fc-text-secondary)' }}>{label}</span>
        <input
          type='number'
          className='fc-input'
          style={{ width: 110 }}
          min={field.min}
          max={field.max}
          aria-label={label}
          value={drafts[field.key] ?? String(field.defaultValue)}
          disabled={disabled}
          onChange={e => onChange(field.key, e.target.value)}
        />
        <span style={{ minWidth: 24, fontSize: 12, color: 'var(--fc-text-secondary)' }}>
          {forwardingFieldUnit(field.key)}
        </span>
      </div>
      <div style={{ fontSize: 11, lineHeight: 1.45, color: 'var(--fc-text-tertiary)' }}>
        {forwardingFieldHint(field.key)}
      </div>
    </div>
  )
}

export function ForwardingConfigSheet({ onClose }: { onClose: () => void }) {
  const [bundle, setBundle] = useState<ForwardingBundle | null>(null)
  const [drafts, setDrafts] = useState<Record<string, string>>(() =>
    initialDrafts([...RETRY_FIELDS, ...TIMEOUT_FIELDS, ...QUEUE_FIELDS]),
  )
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let cancelled = false
    Promise.all([fetchForwardingBundle(), fetchQueueSettings().catch(() => ({}))])
      .then(([b, queue]) => {
        if (cancelled) return
        setBundle(b)
        // 从服务端响应回填全量数值；缺失项回落服务端默认值（超时 30/300/300/300，
        // 重试 3/32/5，排队 2/0）—— 不再用旧硬编码 15/120 静默改掉服务端设置。
        setDrafts(
          draftsFromValues({
            ...normalizeBoundedSettings(b.retry, RETRY_FIELDS),
            ...normalizeBoundedSettings(b.timeouts, TIMEOUT_FIELDS),
            ...normalizeBoundedSettings(queue, QUEUE_FIELDS),
          }),
        )
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoaded(true)
      })
    return () => {
      cancelled = true
    }
  }, [])

  const setDraft = (key: string, value: string) => {
    setDrafts(cur => ({ ...cur, [key]: value }))
  }

  const handleSaveNumbers = async () => {
    if (busy) return
    const retry = validateBoundedDrafts(drafts, RETRY_FIELDS)
    if (!retry.ok) {
      store.toast(
        formatNumericError(t, forwardingFieldLabel(retry.field.key), retry.field, retry.reason, retry.text),
        'danger',
      )
      return
    }
    const timeouts = validateBoundedDrafts(drafts, TIMEOUT_FIELDS)
    if (!timeouts.ok) {
      store.toast(
        formatNumericError(t, forwardingFieldLabel(timeouts.field.key), timeouts.field, timeouts.reason, timeouts.text),
        'danger',
      )
      return
    }
    const queue = validateBoundedDrafts(drafts, QUEUE_FIELDS)
    if (!queue.ok) {
      store.toast(
        formatNumericError(t, forwardingFieldLabel(queue.field.key), queue.field, queue.reason, queue.text),
        'danger',
      )
      return
    }
    setBusy(true)
    try {
      const [savedRetry, savedTimeouts, savedQueue] = await Promise.all([
        saveRetrySettings(retry.values),
        saveTimeoutSettings(timeouts.values),
        saveQueueSettings(queue.values),
      ])
      setDrafts(
        draftsFromValues({
          ...normalizeBoundedSettings(savedRetry, RETRY_FIELDS),
          ...normalizeBoundedSettings(savedTimeouts, TIMEOUT_FIELDS),
          ...normalizeBoundedSettings(savedQueue, QUEUE_FIELDS),
        }),
      )
      store.toast(t('已保存'), 'success')
    } catch (err) {
      store.toast(err instanceof Error ? err.message : t('保存失败'), 'danger')
    } finally {
      setBusy(false)
    }
  }

  return (
    <BottomSheet
      open
      title={t('转发与超时参数')}
      onClose={onClose}
      footer={
        <button
          type='button'
          className='fc-btn is-primary'
          style={{ width: '100%' }}
          disabled={busy || !loaded}
          onClick={handleSaveNumbers}
        >
          {busy ? t('保存中…') : t('保存重试、超时与排队设置')}
        </button>
      }
    >
      <SectionHeader title={t('重试')} />
      <CommonCard>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {RETRY_FIELDS.map(field => (
            <ForwardingNumberField
              key={field.key}
              field={field}
              drafts={drafts}
              disabled={busy || !loaded}
              onChange={setDraft}
            />
          ))}
        </div>
      </CommonCard>

      <SectionHeader title={t('请求超时')} />
      <CommonCard>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {TIMEOUT_FIELDS.map(field => (
            <ForwardingNumberField
              key={field.key}
              field={field}
              drafts={drafts}
              disabled={busy || !loaded}
              onChange={setDraft}
            />
          ))}
        </div>
      </CommonCard>

      <SectionHeader title={t('排队等待')} />
      <CommonCard>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {QUEUE_FIELDS.map(field => (
            <ForwardingNumberField
              key={field.key}
              field={field}
              drafts={drafts}
              disabled={busy || !loaded}
              onChange={setDraft}
            />
          ))}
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
          icon='spark'
          title={t('第三方模型回答完自动折叠过程')}
          subtitle={t('给 Codex 的响应补阶段标记，回答完后像官方模型一样把推理与命令过程折叠起来')}
          trailing={
            <CommonSwitch
              checked={Boolean(bundle?.reasoningCollapse)}
              disabled={!bundle}
              onChange={async next => {
                const prev = bundle
                setBundle(cur => (cur ? { ...cur, reasoningCollapse: next } : cur))
                try {
                  await saveCompatSwitch('reasoning-collapse', next)
                  store.toast(t('已更新'), 'success')
                } catch (err) {
                  setBundle(prev)
                  store.toast(err instanceof Error ? err.message : t('保存失败'), 'danger')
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
        <ListItem
          icon='activity'
          title='额度快照只读接口'
          subtitle='允许网关 Key 只读查询缓存额度（/v1/quota）'
          trailing={
            <CommonSwitch
              checked={Boolean(bundle?.quotaApiEnabled)}
              onChange={async next => {
                const prev = bundle
                setBundle(cur => (cur ? { ...cur, quotaApiEnabled: next } : cur))
                try {
                  await saveCompatSwitch('quota-api', next)
                  store.toast('已更新额度快照接口设置', 'success')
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
        <InsecureHttpNotice base={apiBase()} />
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
