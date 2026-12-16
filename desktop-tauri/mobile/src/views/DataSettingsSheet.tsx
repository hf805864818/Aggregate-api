import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { compactRequestsDb, fetchStorageInfo, type StorageSummary } from '../core/api'
import {
  exportBackup,
  fetchBackupProgress,
  fetchCloudSync,
  loadRetention,
  restoreBackupFromFile,
  saveRetention,
  type ExportBackupResult,
} from '../core/api-data'
import { saveOrShareBackup } from '../core/data-files'
import {
  DEBUG_RETENTION_DAYS,
  RETENTION_FIELDS,
  backupFileKind,
  isRetentionShrink,
  mergeRestorePercent,
  normalizeRestoreResult,
  parseRetentionInput,
  retentionSavedMessage,
  retentionShrinkHead,
  storageSummaryView,
  validateExportPassword,
  validateRestoreFile,
  validateRestorePassword,
  type RestoreProgress,
  type RestoreResult,
  type CloudSyncView,
  type RetentionField,
  type RetentionNumericKey,
  type RetentionSettings,
  type StorageCountKey,
} from '../core/data-settings'
import { formatBytes, formatDateTime, formatNumber } from '../core/format'
import { t } from '../core/i18n'
import { baseLabel } from '../core/servers'
import { pushBackHandler, store, useStore } from '../core/store'
import {
  BottomSheet,
  CommonCard,
  CommonSwitch,
  SectionHeader,
  TonalChip,
} from '../ui/components'
import { CloudSyncSheet } from './CloudSyncSheet'
import { InsecureHttpNotice } from '../ui/security-notice'

/**
 * 手机端「设置 → 数据」总面板（G-22 + S-12）。
 *
 * 四块，与桌面 `DataPane`（settings-page.tsx:1349-1485）同顺序、同 API 口径：
 *   1. 云同步：状态摘要 → 二级面板 `CloudSyncSheet`（完整表单与上传 / 下载 / 导入密钥）
 *   2. 整库备份 / 恢复：`/api/backup/download`、`/api/backup/upload`、`/api/backup/progress`
 *   3. 数据保留：`GET/PUT /api/retention`（五项数字 + 请求日志明细开关；改小需二次确认；
 *      上游调试报文固定 3 天，只读展示）
 *   4. 数据存储（S-12）：`GET /api/storage` 路径 / 可用性 / 占用 / 6 项计数 + 压缩整理
 *
 * 危险操作确认链：
 *   · 备份：设密码（≥12 位 + 二次输入）→ 生成 → 用户点「保存 / 分享」；
 *   · 恢复：选文件 → 输入备份密码（第一步）→ 整库整体替换确认（第二步，明确
 *     「整体替换 + 完成后重新登录」）→ 不可关闭的进度视图 → 结果页；
 *     成功后关闭结果页或点「知道了，重新登录」都走 `store.clearCredentials()`
 *     强制重新登录；失败不自动替换（服务端保证），停留在失败结果页；
 *   · 缩短数据保留：改小或读不到旧值时弹「确认缩减数据保留」二次确认；
 *   · 云同步下载：读远端摘要 → 确认整体替换；密钥指纹不一致先输同步密码导入密钥。
 *
 * 文件存取：恢复选文件用隐藏 `<input type="file" accept=".a2ab,.sql">`（与
 * plugins-file-install.ts 同一路线）；备份保存 / 分享见 core/data-files.ts
 * （原生 Capacitor Share/Filesystem 可用时优先，其次 Web Share，最后 `<a download>`）。
 */

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function DangerNote({ title, children }: { title?: ReactNode; children: ReactNode }) {
  return (
    <div
      style={{
        background: 'var(--fc-danger-soft)',
        color: 'var(--fc-danger)',
        borderRadius: 12,
        padding: '10px 12px',
        fontSize: 12,
        lineHeight: 1.6,
      }}
    >
      {title ? <div style={{ fontWeight: 700, marginBottom: 2 }}>{title}</div> : null}
      {children}
    </div>
  )
}

function Hint({ children }: { children: ReactNode }) {
  return (
    <div style={{ fontSize: 11.5, lineHeight: 1.6, color: 'var(--fc-text-tertiary)' }}>
      {children}
    </div>
  )
}

/* ─── 数据保留面板 ─────────────────────────────────────────── */

function RetentionPanel({ reloadKey }: { reloadKey: number }) {
  const [settings, setSettings] = useState<RetentionSettings | null>(null)
  const [drafts, setDrafts] = useState<Record<RetentionNumericKey, string> | null>(null)
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<RetentionNumericKey, string>>>({})
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [busyKey, setBusyKey] = useState<RetentionNumericKey | 'toggle' | null>(null)
  const [confirm, setConfirm] = useState<{
    field: RetentionField
    value: number
    head: string
  } | null>(null)

  const alive = useRef(true)
  const settingsRef = useRef<RetentionSettings | null>(null)
  const draftsRef = useRef<Record<RetentionNumericKey, string> | null>(null)
  const busyRef = useRef<RetentionNumericKey | 'toggle' | null>(null)
  const confirmRef = useRef<typeof confirm>(null)
  settingsRef.current = settings
  draftsRef.current = drafts
  busyRef.current = busyKey
  confirmRef.current = confirm

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  const applySettings = useCallback((next: RetentionSettings) => {
    setSettings(next)
    setError('')
    setFieldErrors({})
    setDrafts({
      logRetentionDays: String(next.logRetentionDays),
      logRetentionCount: String(next.logRetentionCount),
      requestLogRetentionDays: String(next.requestLogRetentionDays),
      requestLogRetentionCount: String(next.requestLogRetentionCount),
      dailyAggregateRetentionDays: String(next.dailyAggregateRetentionDays),
    })
  }, [])

  const reload = useCallback(
    async (silent = false) => {
      setLoading(true)
      try {
        const next = await loadRetention()
        if (!alive.current) return
        applySettings(next)
      } catch (failure) {
        if (!alive.current) return
        setError(messageOf(failure))
        if (!silent) store.toast(t('读取数据保留设置失败'), 'danger')
      } finally {
        if (alive.current) setLoading(false)
      }
    },
    [applySettings],
  )

  useEffect(() => {
    void reload(true)
  }, [reload, reloadKey])

  // 缩减保留的二次确认框打开时压一层返回键处理器：返回键 = 取消（不删数据）
  useEffect(() => {
    if (!confirm) return
    return pushBackHandler(() => {
      const target = confirmRef.current
      const prev = settingsRef.current
      setConfirm(null)
      if (target && prev) {
        setDrafts(current =>
          current ? { ...current, [target.field.key]: String(prev[target.field.key]) } : current,
        )
      }
    })
  }, [confirm])

  const syncDraftsAfterSave = (
    saved: RetentionSettings,
    oldSettings: RetentionSettings | null,
    savedField: RetentionNumericKey,
  ) => {
    setDrafts(prev => {
      if (!prev) return prev
      const next = { ...prev }
      for (const field of RETENTION_FIELDS) {
        if (field.key === savedField) {
          next[field.key] = String(saved[field.key])
        } else if (!oldSettings || prev[field.key] === String(oldSettings[field.key])) {
          next[field.key] = String(saved[field.key])
        }
      }
      return next
    })
  }

  const commitField = async (field: RetentionField, value: number, shrinking: boolean) => {
    if (busyRef.current || !settingsRef.current) return
    const oldSettings = settingsRef.current
    setBusyKey(field.key)
    try {
      const saved = await saveRetention({ [field.key]: value })
      if (!alive.current) return
      setSettings(saved)
      setError('')
      setFieldErrors(current => ({ ...current, [field.key]: '' }))
      syncDraftsAfterSave(saved, oldSettings, field.key)
      store.toast(retentionSavedMessage(field, saved[field.key], shrinking), 'success')
    } catch (failure) {
      if (!alive.current) return
      store.toast(t('保存失败：{message}', { message: messageOf(failure) }), 'danger')
      await reload(true)
    } finally {
      if (alive.current) setBusyKey(null)
    }
  }

  const saveField = async (field: RetentionField) => {
    if (busyRef.current || !settingsRef.current) return
    const raw = draftsRef.current?.[field.key] ?? ''
    const parsed = parseRetentionInput(field, raw)
    if (!parsed.ok) {
      setFieldErrors(current => ({ ...current, [field.key]: parsed.message }))
      return
    }
    setFieldErrors(current => ({ ...current, [field.key]: '' }))
    const previousRaw = settingsRef.current[field.key]
    const previous = Number.isInteger(previousRaw) ? previousRaw : null
    if (previous !== null && parsed.value === previous) {
      setDrafts(current =>
        current ? { ...current, [field.key]: String(previous) } : current,
      )
      return
    }
    const shrinking = isRetentionShrink(previous, parsed.value)
    if (shrinking) {
      setConfirm({
        field,
        value: parsed.value,
        head: retentionShrinkHead(field, previous, parsed.value),
      })
      return
    }
    await commitField(field, parsed.value, shrinking)
  }

  const cancelConfirm = () => {
    const target = confirm
    const prev = settings
    setConfirm(null)
    if (target && prev) {
      setDrafts(current =>
        current ? { ...current, [target.field.key]: String(prev[target.field.key]) } : current,
      )
    }
  }

  const acceptConfirm = () => {
    const target = confirm
    setConfirm(null)
    if (!target) return
    void commitField(target.field, target.value, true)
  }

  const toggleRequestLog = async (next: boolean) => {
    if (busyRef.current || !settingsRef.current) return
    const oldSettings = settingsRef.current
    setBusyKey('toggle')
    setSettings({ ...oldSettings, requestLogEnabled: next })
    try {
      const saved = await saveRetention({ requestLogEnabled: next })
      if (!alive.current) return
      setSettings(current => (current ? { ...current, requestLogEnabled: saved.requestLogEnabled } : saved))
      store.toast(
        next
          ? t('✅ 已开启请求日志明细记录')
          : t('已关闭请求日志明细记录（已有历史不会被删除）'),
        'success',
      )
    } catch (failure) {
      if (!alive.current) return
      setSettings(oldSettings)
      store.toast(t('保存失败：{message}', { message: messageOf(failure) }), 'danger')
      await reload(true)
    } finally {
      if (alive.current) setBusyKey(null)
    }
  }

  const disabled = loading || busyKey !== null

  return (
    <>
      <SectionHeader
        title={t('数据保留')}
        trailing={
          <button
            type='button'
            className='fc-btn is-tonal is-sm is-pill'
            disabled={disabled}
            onClick={() => void reload(false)}
          >
            {t('刷新')}
          </button>
        }
      />
      <CommonCard>
        {!settings ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {error ? (
              <div style={{ fontSize: 12.5, color: 'var(--fc-danger)', whiteSpace: 'pre-wrap' }}>
                {t('读取数据保留设置失败')}：{error}
              </div>
            ) : (
              <div style={{ fontSize: 13, color: 'var(--fc-text-secondary)' }}>
                {t('正在加载…')}
              </div>
            )}
            <div>
              <button
                type='button'
                className='fc-btn is-tonal is-sm is-pill'
                disabled={loading}
                onClick={() => void reload(false)}
              >
                {t('重试')}
              </button>
            </div>
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
              }}
            >
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ fontSize: 13.5, fontWeight: 600 }}>
                  {t('记录请求日志明细')}
                </div>
                <div
                  style={{
                    fontSize: 11.5,
                    lineHeight: 1.55,
                    color: 'var(--fc-text-tertiary)',
                    marginTop: 2,
                  }}
                >
                  {t(
                    '关闭后不写入逐条请求与正文，显著减少磁盘写入；按天报表、限流和 Key 用量仍正常统计。',
                  )}
                </div>
              </div>
              <CommonSwitch
                checked={settings.requestLogEnabled}
                disabled={disabled}
                onChange={next => void toggleRequestLog(next)}
              />
            </div>

            {RETENTION_FIELDS.map(field => {
              const draft = drafts?.[field.key] ?? ''
              const dirtyValue = draft.trim() !== String(settings[field.key])
              const fieldError = fieldErrors[field.key]
              return (
                <div
                  key={field.key}
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                    paddingTop: 10,
                    borderTop: '1px solid var(--fc-border)',
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                    }}
                  >
                    <span style={{ fontSize: 13.5, fontWeight: 600 }}>{field.label}</span>
                    <span
                      style={{
                        fontSize: 11,
                        color: 'var(--fc-text-tertiary)',
                        flexShrink: 0,
                      }}
                    >
                      {field.min}–{field.max} {field.unit}
                    </span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <input
                      className='fc-input'
                      style={{ flex: 1, minWidth: 0 }}
                      type='text'
                      inputMode='numeric'
                      autoComplete='off'
                      value={draft}
                      disabled={disabled}
                      aria-label={field.label}
                      onChange={event => {
                        const value = event.target.value
                        setDrafts(current =>
                          current ? { ...current, [field.key]: value } : current,
                        )
                        if (fieldError) {
                          setFieldErrors(current => ({ ...current, [field.key]: '' }))
                        }
                      }}
                      onKeyDown={event => {
                        if (event.key === 'Enter') {
                          event.preventDefault()
                          void saveField(field)
                        }
                      }}
                    />
                    <span
                      style={{
                        fontSize: 12.5,
                        color: 'var(--fc-text-secondary)',
                        flexShrink: 0,
                      }}
                    >
                      {field.unit}
                    </span>
                    <button
                      type='button'
                      className='fc-btn is-tonal is-sm is-pill'
                      disabled={disabled || !dirtyValue}
                      onClick={() => void saveField(field)}
                    >
                      {busyKey === field.key ? t('保存中…') : t('保存')}
                    </button>
                  </div>
                  {fieldError ? (
                    <span style={{ fontSize: 12, color: 'var(--fc-danger)' }}>{fieldError}</span>
                  ) : null}
                  <Hint>{field.hint}</Hint>
                </div>
              )
            })}

            <div
              className='fc-inner-block'
              style={{ display: 'flex', flexDirection: 'column', gap: 4 }}
            >
              <div style={{ fontSize: 13.5, fontWeight: 600 }}>{t('上游调试报文')}</div>
              <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', lineHeight: 1.55 }}>
                {t('最多保留 {days} 天（服务端固定保留期，不提供修改接口）', {
                  days: DEBUG_RETENTION_DAYS,
                })}
              </div>
              <Hint>
                {t('上游调试报文与下游正文只记录在调试模式下产生的新请求；关闭调试模式不会删除已保存的报文。')}
              </Hint>
            </div>

            <Hint>
              {t('保存后立即生效：保留天数和数量上限同时生效，调小任一项会立即清理超出的历史数据，且不可恢复。')}
            </Hint>
          </div>
        )}
      </CommonCard>

      <BottomSheet
        open={confirm !== null}
        title={t('确认缩减数据保留')}
        onClose={cancelConfirm}
        footer={
          <div style={{ display: 'flex', gap: 10 }}>
            <button
              type='button'
              className='fc-btn'
              style={{ flex: 'none' }}
              onClick={cancelConfirm}
            >
              {t('取消')}
            </button>
            <button
              type='button'
              className='fc-btn is-danger'
              style={{ flex: 1 }}
              onClick={acceptConfirm}
            >
              {t('继续并清理')}
            </button>
          </div>
        }
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <DangerNote>
            <div>{confirm?.head}</div>
            <strong>{t('超出的历史数据会被立即删除，且不可恢复。')}</strong>
            {t('确定继续？')}
          </DangerNote>
        </div>
      </BottomSheet>
    </>
  )
}

/* ─── 数据存储面板（S-12） ─────────────────────────────────── */

const STORAGE_COUNTS: ReadonlyArray<{ key: StorageCountKey; label: string }> = [
  { key: 'accounts', label: t('账号') },
  { key: 'logs', label: t('事件日志') },
  { key: 'requests', label: t('请求记录') },
  { key: 'dailyDays', label: t('报表天数') },
  { key: 'upstreamRaw', label: t('上游调试报文') },
  { key: 'downstreamRaw', label: t('下游正文') },
]

function StoragePanel({ reloadKey }: { reloadKey: number }) {
  const [storage, setStorage] = useState<StorageSummary | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [compacting, setCompacting] = useState(false)
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  const load = useCallback(async (silent = false) => {
    setLoading(true)
    try {
      const next = await fetchStorageInfo()
      if (!alive.current) return
      setStorage(next)
      setError('')
    } catch (failure) {
      if (!alive.current) return
      const message = messageOf(failure)
      setError(message)
      if (!silent) store.toast(t('读取数据存储信息失败'), 'danger')
    } finally {
      if (alive.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load(true)
  }, [load, reloadKey])

  const compact = async () => {
    if (compacting) return
    setCompacting(true)
    try {
      await compactRequestsDb()
      if (!alive.current) return
      store.toast(t('数据库压缩整理完成'), 'success')
      await load(true)
    } catch (failure) {
      if (alive.current) store.toast(messageOf(failure), 'danger')
    } finally {
      if (alive.current) setCompacting(false)
    }
  }

  const view = storageSummaryView(storage)
  const countText = (key: StorageCountKey): string => {
    const value = view.counts[key]
    return value === null ? '—' : formatNumber(value)
  }
  const bytesText = view.bytes === null ? '—' : formatBytes(view.bytes)
  const badge = !storage
    ? error
      ? { tone: 'danger' as const, label: t('不可用') }
      : { tone: 'neutral' as const, label: t('正在加载…') }
    : view.available
      ? { tone: 'success' as const, label: t('可用') }
      : { tone: 'danger' as const, label: t('不可用') }

  return (
    <>
      <SectionHeader
        title={t('数据存储')}
        trailing={
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <TonalChip tone={badge.tone}>{badge.label}</TonalChip>
            <button
              type='button'
              className='fc-btn is-tonal is-sm is-pill'
              disabled={loading || compacting}
              onClick={() => void load(false)}
            >
              {t('刷新')}
            </button>
          </div>
        }
      />
      <CommonCard>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {error && !storage ? (
            <div style={{ fontSize: 12.5, color: 'var(--fc-danger)', whiteSpace: 'pre-wrap' }}>
              {t('读取数据存储信息失败')}：{error}
            </div>
          ) : null}
          {!view.available && storage ? (
            <div style={{ fontSize: 12, color: 'var(--fc-warning)', lineHeight: 1.55 }}>
              {t('数据库当前不可用，各表计数暂不可读（路径仍照常显示）。')}
            </div>
          ) : null}

          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--fc-text-secondary)' }}>
              {t('数据库文件')}
            </span>
            <span
              className='fc-mono'
              style={{
                fontSize: 12,
                color: 'var(--fc-text)',
                wordBreak: 'break-all',
                lineHeight: 1.5,
              }}
            >
              {view.path}
            </span>
            <Hint>
              {t('配置目录下的 agent2api.db（账号、日志、请求记录、调试报文与设置都在里面）。')}
            </Hint>
          </div>

          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              paddingTop: 10,
              borderTop: '1px solid var(--fc-border)',
            }}
          >
            <div>
              <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--fc-text-secondary)' }}>
                {t('占用大小')}
              </div>
              <div style={{ fontSize: 14, fontWeight: 700, marginTop: 2 }}>{bytesText}</div>
            </div>
            <button
              type='button'
              className='fc-btn is-tonal is-sm is-pill'
              disabled={compacting || loading}
              onClick={() => void compact()}
            >
              {compacting ? t('整理中…') : t('压缩整理')}
            </button>
          </div>
          <Hint>
            {t('数据库主文件与 WAL 文件的总占用，与请求日志清理弹窗采用同一口径；清理后可压缩数据库回收空闲空间。')}
          </Hint>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: '1fr 1fr',
              gap: 8,
              paddingTop: 10,
              borderTop: '1px solid var(--fc-border)',
            }}
          >
            {STORAGE_COUNTS.map(item => (
              <div
                key={item.key}
                className='fc-inner-block'
                style={{ display: 'flex', flexDirection: 'column', gap: 2, padding: '10px 12px' }}
              >
                <span style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
                  {item.label}
                </span>
                <span style={{ fontSize: 15, fontWeight: 700 }}>{countText(item.key)}</span>
              </div>
            ))}
          </div>
          <Hint>
            {t('全部数据（账号、事件日志、请求记录、调试报文、设置）统一保存在配置目录下的 agent2api.db 中，加密密钥单独保存在库外。跨机器备份请使用「整库备份 / 恢复」，不要只复制数据库。更换保存位置请设置环境变量 AGENT2API_PROXY_HOME 后重启程序。')}
          </Hint>
        </div>
      </CommonCard>
    </>
  )
}

/* ─── 恢复状态机 ───────────────────────────────────────────── */

type RestoreState =
  | { step: 'idle' }
  | { step: 'form'; file: File; password: string; error: string }
  | { step: 'confirm'; file: File; password: string }
  | { step: 'running'; startedAt: number; phase: string; percent: number }
  | {
      step: 'result'
      done: boolean
      reloginRequired: boolean
      result: RestoreResult | null
      error: string
      startedAt: number
      finishedAt: number
    }

const RESTORE_POLL_MS = 500

/* ─── 总面板 ───────────────────────────────────────────────── */

export function DataSettingsSheet({ onClose }: { onClose: () => void }) {
  const { server } = useStore()
  const serverLabel = server?.name?.trim() || (server?.base ? baseLabel(server.base) : t('当前服务器'))

  const [sub, setSub] = useState<'main' | 'cloud-sync'>('main')
  const [reloadKey, setReloadKey] = useState(0)

  // 云同步状态摘要（主面板）
  const [cloudStatus, setCloudStatus] = useState<CloudSyncView | null>(null)
  const [cloudStatusError, setCloudStatusError] = useState('')

  // 整库备份
  const [includeLogs, setIncludeLogs] = useState(true)
  const [exportOpen, setExportOpen] = useState(false)
  const [exportPassword, setExportPassword] = useState('')
  const [exportRepeat, setExportRepeat] = useState('')
  const [exportError, setExportError] = useState('')
  const [exportBusy, setExportBusy] = useState(false)
  const [exportPercent, setExportPercent] = useState<number | null>(null)
  const [exported, setExported] = useState<ExportBackupResult | null>(null)
  const [savingOutcome, setSavingOutcome] = useState(false)

  // 整库恢复
  const [restore, setRestore] = useState<RestoreState>({ step: 'idle' })
  const [nowTick, setNowTick] = useState(() => Date.now())

  const alive = useRef(true)
  const subRef = useRef(sub)
  const restoreRef = useRef(restore)
  const exportOpenRef = useRef(exportOpen)
  const exportBusyRef = useRef(exportBusy)
  const exportedRef = useRef(exported)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const pollRef = useRef<number | null>(null)
  const settledRef = useRef(false)
  const attemptRef = useRef(0)
  subRef.current = sub
  restoreRef.current = restore
  exportOpenRef.current = exportOpen
  exportBusyRef.current = exportBusy
  exportedRef.current = exported

  const stopPolling = useCallback(() => {
    if (pollRef.current !== null) {
      window.clearInterval(pollRef.current)
      pollRef.current = null
    }
  }, [])

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      stopPolling()
    }
  }, [stopPolling])

  const refreshCloudStatus = useCallback(async () => {
    try {
      const data = await fetchCloudSync()
      if (!alive.current) return
      setCloudStatus(data)
      setCloudStatusError('')
    } catch (failure) {
      if (!alive.current) return
      setCloudStatusError(messageOf(failure))
    }
  }, [])

  useEffect(() => {
    if (sub !== 'main') return
    void refreshCloudStatus()
  }, [sub, reloadKey, refreshCloudStatus])

  useEffect(() => {
    if (restore.step !== 'running') return
    const timer = window.setInterval(() => setNowTick(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [restore.step])

  const forceRelogin = useCallback(() => {
    stopPolling()
    setExported(null)
    setExportOpen(false)
    store.clearCredentials()
  }, [stopPolling])

  const handleClose = useCallback(() => {
    const current = restoreRef.current
    if (current.step === 'running') return
    if (
      current.step === 'result' &&
      (current.done || current.reloginRequired)
    ) {
      forceRelogin()
      return
    }
    onClose()
  }, [forceRelogin, onClose])

  // 主返回键：按当前弹层逐级关闭
  useEffect(() => {
    return pushBackHandler(() => {
      if (subRef.current === 'cloud-sync') {
        setSub('main')
        return
      }
      const current = restoreRef.current
      if (current.step === 'running') return
      if (current.step === 'result') {
        if (current.done || current.reloginRequired) {
          forceRelogin()
          return
        }
        setRestore({ step: 'idle' })
        return
      }
      if (current.step === 'confirm') {
        setRestore({
          step: 'form',
          file: current.file,
          password: current.password,
          error: '',
        })
        return
      }
      if (current.step === 'form') {
        setRestore({ step: 'idle' })
        return
      }
      if (exportedRef.current) {
        setExported(null)
        return
      }
      if (exportOpenRef.current) {
        if (!exportBusyRef.current) setExportOpen(false)
        return
      }
      handleClose()
    })
  }, [forceRelogin, handleClose])

  /* ── 备份动作 ── */

  const openExport = () => {
    if (exportBusy || restore.step === 'running' || restore.step === 'result') return
    setExportPassword('')
    setExportRepeat('')
    setExportError('')
    setExportPercent(null)
    setExportOpen(true)
  }

  const submitExport = async () => {
    if (exportBusy) return
    const passwordError = validateExportPassword(exportPassword)
    if (passwordError) {
      setExportError(passwordError)
      return
    }
    if (exportPassword !== exportRepeat) {
      setExportError(t('两次输入的备份密码不一致'))
      return
    }
    const password = exportPassword
    setExportPassword('')
    setExportRepeat('')
    setExportError('')
    setExportPercent(null)
    setExportBusy(true)
    try {
      const result = await exportBackup({
        includeLogs,
        password,
        onProgress: percent => {
          if (alive.current) setExportPercent(percent)
        },
      })
      if (!alive.current) return
      setExportOpen(false)
      setExported(result)
    } catch (failure) {
      if (alive.current) setExportError(messageOf(failure))
    } finally {
      if (alive.current) setExportBusy(false)
    }
  }

  const handleSaveOrShare = async () => {
    if (!exported || savingOutcome) return
    setSavingOutcome(true)
    try {
      const outcome = await saveOrShareBackup(exported.blob, exported.filename)
      if (!alive.current) return
      if (outcome === 'cancelled') {
        store.toast(t('已取消保存 / 分享'))
      } else if (outcome === 'shared') {
        store.toast(t('已打开系统分享'), 'success')
        setExported(null)
      } else {
        store.toast(t('已开始保存备份文件'), 'success')
        setExported(null)
      }
    } catch (failure) {
      if (alive.current) {
        store.toast(t('保存备份文件失败：{message}', { message: messageOf(failure) }), 'danger')
      }
    } finally {
      if (alive.current) setSavingOutcome(false)
    }
  }

  /* ── 恢复动作 ── */

  const finishSuccess = useCallback(
    (result: RestoreResult, startedAt: number, finishedAt: number) => {
      if (settledRef.current) return
      settledRef.current = true
      stopPolling()
      if (!alive.current) return
      setRestore({
        step: 'result',
        done: true,
        reloginRequired: false,
        result,
        error: '',
        startedAt: startedAt || attemptRef.current,
        finishedAt: finishedAt || Date.now(),
      })
    },
    [stopPolling],
  )

  const finishFailure = useCallback(
    (message: string, reloginRequired = false) => {
      if (settledRef.current) return
      settledRef.current = true
      stopPolling()
      if (!alive.current) return
      setRestore({
        step: 'result',
        done: false,
        reloginRequired,
        result: null,
        error: message || t('原因未知'),
        startedAt: attemptRef.current,
        finishedAt: Date.now(),
      })
    },
    [stopPolling],
  )

  const beginPolling = useCallback(
    (attemptStartedAt: number) => {
      stopPolling()
      let querying = false
      const tick = async () => {
        if (settledRef.current || querying) return
        querying = true
        try {
          const progress: RestoreProgress = await fetchBackupProgress()
          if (!alive.current || settledRef.current) return
          // 上一次恢复留下的旧快照（早于本次尝试）一律无视
          if (!progress.startedAt || progress.startedAt < attemptStartedAt) return
          if (progress.active) {
            setRestore(current => {
              if (current.step !== 'running') return current
              return {
                ...current,
                phase: progress.phase || current.phase,
                percent: mergeRestorePercent(current.percent, progress.percent),
                startedAt: progress.startedAt || current.startedAt,
              }
            })
            return
          }
          if (progress.done) {
            finishSuccess(
              normalizeRestoreResult(progress.result),
              progress.startedAt || attemptStartedAt,
              progress.finishedAt || Date.now(),
            )
          } else if (progress.failed) {
            finishFailure(progress.error || t('恢复失败'))
          }
        } catch {
          // 静默：恢复收尾会清空面板令牌，轮询可能先拿到 401；以上传请求的返回值为准
        } finally {
          querying = false
        }
      }
      void tick()
      pollRef.current = window.setInterval(() => void tick(), RESTORE_POLL_MS)
    },
    [finishFailure, finishSuccess, stopPolling],
  )

  const startRestore = async (file: File, password: string) => {
    // 同步置忙：确认按钮连点两次时第二次会被这里挡住（state 更新是异步的）
    if (restoreRef.current.step === 'running') return
    const attemptStartedAt = Date.now()
    attemptRef.current = attemptStartedAt
    settledRef.current = false
    setNowTick(attemptStartedAt)
    const runningState: RestoreState = {
      step: 'running',
      startedAt: attemptStartedAt,
      phase: t('正在上传备份文件…'),
      percent: 5,
    }
    restoreRef.current = runningState
    setRestore(runningState)
    beginPolling(attemptStartedAt)
    try {
      const result = await restoreBackupFromFile(file, password)
      if (settledRef.current) return
      finishSuccess(normalizeRestoreResult(result), attemptStartedAt, Date.now())
    } catch (failure) {
      if (settledRef.current) return
      // 断线不等于失败：后端可能仍在恢复，查一次进度，仍在跑就交给轮询收口
      let progress: RestoreProgress | null = null
      let progressError: unknown = null
      try {
        progress = await fetchBackupProgress()
      } catch (error) {
        progressError = error
      }
      if (!alive.current || settledRef.current) return
      if (progress && progress.startedAt >= attemptStartedAt) {
        if (progress.active) {
          setRestore(current =>
            current.step === 'running'
              ? {
                  ...current,
                  phase: progress?.phase || current.phase,
                  percent: mergeRestorePercent(current.percent, progress?.percent ?? 0),
                }
              : current,
          )
          return
        }
        if (progress.done) {
          finishSuccess(
            normalizeRestoreResult(progress.result),
            progress.startedAt,
            progress.finishedAt || Date.now(),
          )
          return
        }
        if (progress.failed) {
          finishFailure(progress.error || messageOf(failure))
          return
        }
      }
      // 进度接口 401：恢复末尾清空了面板令牌——多半已收口但响应丢失；要求重新登录确认
      const status =
        progressError && typeof progressError === 'object' && 'status' in progressError
          ? Number((progressError as { status?: unknown }).status)
          : 0
      if (status === 401) {
        finishFailure(
          t('管理会话已失效，整库恢复可能已经完成；请重新登录后确认数据。'),
          true,
        )
        return
      }
      finishFailure(messageOf(failure))
    }
  }

  const handleFilePicked = (file: File | null | undefined) => {
    if (!file) return
    const error = validateRestoreFile(file)
    if (error) {
      store.toast(error, 'danger')
      return
    }
    setRestore({ step: 'form', file, password: '', error: '' })
  }

  const submitRestoreForm = () => {
    if (restore.step !== 'form') return
    const error = validateRestorePassword(restore.password, restore.file.name)
    if (error) {
      setRestore({ ...restore, error })
      return
    }
    setRestore({ step: 'confirm', file: restore.file, password: restore.password })
  }

  const submitRestoreConfirm = () => {
    if (restore.step !== 'confirm') return
    const file = restore.file
    const password = restore.password
    setRestore({ step: 'idle' })
    void startRestore(file, password)
  }

  if (sub === 'cloud-sync') {
    return <CloudSyncSheet onBack={() => setSub('main')} />
  }

  const restoreRunning = restore.step === 'running'
  const restoreResult = restore.step === 'result' ? restore : null

  const title = restoreRunning
    ? t('正在恢复整库')
    : restoreResult
      ? restoreResult.done
        ? t('整库恢复完成')
        : t('整库恢复失败')
      : t('数据管理')

  const elapsedSeconds = restoreRunning
    ? Math.max(0, Math.round((nowTick - restore.startedAt) / 1000))
    : 0
  const elapsedText =
    elapsedSeconds < 60
      ? t('{n} 秒', { n: elapsedSeconds })
      : t('{m} 分 {s} 秒', { m: Math.floor(elapsedSeconds / 60), s: elapsedSeconds % 60 })

  const resultElapsed = (() => {
    if (!restoreResult) return ''
    const seconds = Math.max(
      0,
      Math.round(((restoreResult.finishedAt || Date.now()) - restoreResult.startedAt) / 1000),
    )
    return seconds < 60
      ? t('{n} 秒', { n: seconds })
      : t('{m} 分 {s} 秒', { m: Math.floor(seconds / 60), s: seconds % 60 })
  })()

  const formRestore = restore.step === 'form' ? restore : null
  const confirmRestore = restore.step === 'confirm' ? restore : null

  return (
    <>
      <BottomSheet
        open
        title={
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <span>{title}</span>
            {!restoreRunning && !restoreResult ? (
              <TonalChip tone='neutral'>{serverLabel}</TonalChip>
            ) : null}
          </span>
        }
        onClose={handleClose}
        actions={
          !restoreRunning && !restoreResult ? (
            <button
              type='button'
              className='fc-btn is-sm is-pill'
              disabled={exportBusy}
              onClick={() => setReloadKey(key => key + 1)}
            >
              {t('刷新')}
            </button>
          ) : null
        }
        footer={
          restoreRunning ? (
            <button type='button' className='fc-btn' disabled style={{ width: '100%' }}>
              {t('恢复中，请稍候…')}
            </button>
          ) : restoreResult ? (
            restoreResult.done || restoreResult.reloginRequired ? (
              <button
                type='button'
                className='fc-btn is-primary'
                style={{ width: '100%' }}
                onClick={forceRelogin}
              >
                {t('知道了，重新登录')}
              </button>
            ) : (
              <button
                type='button'
                className='fc-btn is-tonal'
                style={{ width: '100%' }}
                onClick={() => setRestore({ step: 'idle' })}
              >
                {t('知道了')}
              </button>
            )
          ) : (
            <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', textAlign: 'center' }}>
              {t('后台数据由网关统一保存；整库备份 / 恢复前请先确认已了解数据替换后果。')}
            </div>
          )
        }
      >
        {restoreRunning ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14, padding: '8px 2px' }}>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
              }}
            >
              <span style={{ fontSize: 14, fontWeight: 600 }}>{restore.phase}</span>
              <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)', flexShrink: 0 }}>
                {t('已用时 {time}', { time: elapsedText })}
              </span>
            </div>
            <div
              style={{
                height: 8,
                borderRadius: 999,
                background: 'var(--fc-inset)',
                overflow: 'hidden',
              }}
            >
              <div
                style={{
                  height: '100%',
                  width: `${Math.max(3, Math.min(100, restore.percent))}%`,
                  background: 'var(--fc-primary)',
                  transition: 'width 220ms ease',
                }}
              />
            </div>
            <div style={{ fontSize: 12, color: 'var(--fc-text-tertiary)', textAlign: 'right' }}>
              {restore.percent}%
            </div>
            <DangerNote>
              {t('恢复期间请不要关闭应用或退出登录——中途中断会让数据停在一个不完整的状态。完成后本页会要求重新登录。')}
            </DangerNote>
          </div>
        ) : restoreResult ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: '6px 2px' }}>
            <div style={{ fontSize: 13, color: 'var(--fc-text-secondary)' }}>
              {t('总耗时 {time}', { time: resultElapsed })}
            </div>
            {restoreResult.done && restoreResult.result ? (
              <>
                <div
                  style={{
                    background: 'var(--fc-success-soft)',
                    color: 'var(--fc-success)',
                    borderRadius: 12,
                    padding: '12px 14px',
                    fontSize: 14,
                    fontWeight: 700,
                  }}
                >
                  {t('✅ 已恢复 {n} 张表', { n: restoreResult.result.tableCount })}
                </div>
                {restoreResult.result.safetyBackup ? (
                  <Hint>
                    {t('替换前的数据已自动备份为 {name}（在数据目录的 backups/ 下，可整文件拷回）', {
                      name: restoreResult.result.safetyBackup,
                    })}
                  </Hint>
                ) : null}
                {restoreResult.result.localKeysPreserved ? (
                  <Hint>
                    {t('已使用本机密钥重新加密 {n} 项凭证，原有密钥未被覆盖。', {
                      n: restoreResult.result.reencryptedSecrets,
                    })}
                  </Hint>
                ) : null}
                {restoreResult.result.warning ? (
                  <DangerNote title={t('⚠️ 密钥警告')}>
                    {restoreResult.result.warning}
                  </DangerNote>
                ) : null}
                <Hint>
                  {t('恢复已完成整体替换，服务器上的面板登录态已失效；请点下方按钮重新登录。')}
                </Hint>
              </>
            ) : (
              <>
                <DangerNote title={t('恢复没有完成')}>
                  {restoreResult.error}
                </DangerNote>
                <Hint>
                  {t('密码、文件或密钥校验失败时不会替换主库；替换阶段失败会尝试回滚，实际结果以上方错误说明为准。')}
                </Hint>
              </>
            )}
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, paddingBottom: 8 }}>
            {/* ── 云同步 ── */}
            <SectionHeader
              title={t('云同步')}
              trailing={
                <button
                  type='button'
                  className='fc-btn is-tonal is-sm is-pill'
                  onClick={() => setSub('cloud-sync')}
                >
                  {t('管理')}
                </button>
              }
            />
            <CommonCard>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  {cloudStatus ? (
                    <TonalChip tone={cloudStatus.enabled ? 'success' : 'neutral'}>
                      {cloudStatus.enabled ? t('已启用') : t('未启用')}
                    </TonalChip>
                  ) : cloudStatusError ? (
                    <TonalChip tone='danger'>{t('不可用')}</TonalChip>
                  ) : (
                    <TonalChip tone='neutral'>{t('正在加载…')}</TonalChip>
                  )}
                  {cloudStatus ? (
                    <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>
                      {cloudStatus.provider === 's3' ? t('S3 兼容存储') : 'WebDAV'}
                      {' · '}
                      {cloudStatus.autoSync
                        ? t('自动同步已开启')
                        : t('仅用本地数据')}
                    </span>
                  ) : null}
                </div>
                <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)', lineHeight: 1.55 }}>
                  {cloudStatus
                    ? cloudStatus.status?.lastSyncAt
                      ? t('上次同步：{time}（{action}）', {
                          time: formatDateTime(cloudStatus.status.lastSyncAt),
                          action:
                            cloudStatus.status.lastAction === 'download' ? t('下载') : t('上传'),
                        })
                      : t('还没有同步过。')
                    : cloudStatusError
                      ? t('无法读取云同步状态')
                      : t('正在加载…')}
                </div>
                {cloudStatus?.remotePath ? (
                  <div
                    style={{
                      fontSize: 11.5,
                      color: 'var(--fc-text-tertiary)',
                      wordBreak: 'break-all',
                    }}
                  >
                    {t('远端路径：{path}', { path: cloudStatus.remotePath })}
                  </div>
                ) : null}
                {cloudStatus?.status?.lastError ? (
                  <div style={{ fontSize: 12, color: 'var(--fc-danger)', whiteSpace: 'pre-wrap' }}>
                    {t('上次同步失败：{message}', { message: cloudStatus.status.lastError })}
                  </div>
                ) : null}
                {cloudStatusError ? (
                  <div style={{ fontSize: 12, color: 'var(--fc-text-tertiary)' }}>
                    {cloudStatusError}
                  </div>
                ) : null}
                <Hint>
                  {t(
                    '把账号、网关配置、自定义提供商、Agent 配置、代理池 / 订阅、签到与余额记录同步到 WebDAV 或 S3 兼容存储，换台机器后一键取回。事件日志、请求明细、调试报文与面板登录态不在同步范围内（它们是本机的运行痕迹）。',
                  )}
                </Hint>
              </div>
            </CommonCard>

            {/* ── 整库备份 / 恢复 ── */}
            <SectionHeader title={t('整库备份 / 恢复')} />
            <CommonCard>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <TonalChip tone='neutral'>{t('密码加密 · 包含恢复密钥')}</TonalChip>
                </div>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 12,
                  }}
                >
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontSize: 13.5, fontWeight: 600 }}>
                      {t('包含日志与调试报文')}
                    </div>
                    <div
                      style={{
                        fontSize: 11.5,
                        lineHeight: 1.55,
                        color: 'var(--fc-text-tertiary)',
                        marginTop: 2,
                      }}
                    >
                      {t(
                        '取消勾选后只备份业务数据（账号、配置与余额记录），文件显著变小；事件日志、请求统计与调试报文不会进入备份文件。',
                      )}
                    </div>
                  </div>
                  <CommonSwitch
                    checked={includeLogs}
                    disabled={exportBusy}
                    onChange={setIncludeLogs}
                  />
                </div>
                <Hint>
                  {t(
                    '一个 .a2ab 文件即可跨机器恢复，账号、网关 Key 与云同步凭据无需另行复制密钥。插件程序与库外文件不在整库备份范围。',
                  )}
                </Hint>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button
                    type='button'
                    className='fc-btn is-primary is-sm is-pill'
                    disabled={exportBusy}
                    onClick={openExport}
                  >
                    {exportBusy ? t('备份中…') : t('备份整库')}
                  </button>
                  <button
                    type='button'
                    className='fc-btn is-danger is-sm is-pill'
                    disabled={exportBusy}
                    onClick={() => {
                      if (fileInputRef.current) {
                        fileInputRef.current.value = ''
                        fileInputRef.current.click()
                      }
                    }}
                  >
                    {t('恢复整库')}
                  </button>
                </div>
                <DangerNote>
                  {t(
                    '备份包含账号凭证、网关 Key 与云同步凭据的恢复密钥，整个文件受备份密码保护。请分开保管文件与密码；忘记密码无法恢复。',
                  )}
                </DangerNote>
                <input
                  ref={fileInputRef}
                  type='file'
                  accept='.a2ab,.sql'
                  style={{ display: 'none' }}
                  aria-hidden='true'
                  tabIndex={-1}
                  onChange={event => {
                    const file = event.currentTarget.files?.[0]
                    event.currentTarget.value = ''
                    handleFilePicked(file)
                  }}
                />
              </div>
            </CommonCard>

            {/* ── 数据保留 ── */}
            <RetentionPanel reloadKey={reloadKey} />

            {/* ── 数据存储（S-12） ── */}
            <StoragePanel reloadKey={reloadKey} />
          </div>
        )}
      </BottomSheet>

      {/* 备份密码弹窗 */}
      <BottomSheet
        open={exportOpen}
        title={t('设置备份密码')}
        onClose={() => {
          if (!exportBusy) setExportOpen(false)
        }}
        footer={
          <div style={{ display: 'flex', gap: 10 }}>
            <button
              type='button'
              className='fc-btn'
              style={{ flex: 'none' }}
              disabled={exportBusy}
              onClick={() => setExportOpen(false)}
            >
              {t('取消')}
            </button>
            <button
              type='button'
              className='fc-btn is-primary'
              style={{ flex: 1 }}
              disabled={exportBusy}
              onClick={() => void submitExport()}
            >
              {exportBusy ? t('备份中…') : t('选择位置并加密备份')}
            </button>
          </div>
        }
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <InsecureHttpNotice base={server?.base || ''} />
          <div
            style={{
              background: 'var(--fc-primary-soft)',
              color: 'var(--fc-primary)',
              borderRadius: 12,
              padding: '10px 12px',
              fontSize: 12,
              lineHeight: 1.6,
            }}
          >
            {t('数据库与恢复密钥一起加密保存。密码不会保存在应用或备份中，忘记后无法恢复，请妥善保管。')}
          </div>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--fc-text-secondary)' }}>
              {t('备份密码')}
            </span>
            <input
              className='fc-input'
              type='password'
              autoComplete='new-password'
              maxLength={1024}
              value={exportPassword}
              disabled={exportBusy}
              placeholder={t('至少 12 位')}
              onChange={event => {
                setExportPassword(event.target.value)
                if (exportError) setExportError('')
              }}
            />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--fc-text-secondary)' }}>
              {t('确认备份密码')}
            </span>
            <input
              className='fc-input'
              type='password'
              autoComplete='new-password'
              maxLength={1024}
              value={exportRepeat}
              disabled={exportBusy}
              onChange={event => {
                setExportRepeat(event.target.value)
                if (exportError) setExportError('')
              }}
              onKeyDown={event => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  void submitExport()
                }
              }}
            />
          </label>
          {exportError ? (
            <div role='alert' style={{ fontSize: 12.5, color: 'var(--fc-danger)' }}>
              {exportError}
            </div>
          ) : null}
          {exportBusy ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div
                style={{
                  height: 6,
                  borderRadius: 999,
                  background: 'var(--fc-inset)',
                  overflow: 'hidden',
                }}
              >
                <div
                  style={{
                    height: '100%',
                    width: `${exportPercent !== null ? Math.max(5, exportPercent) : 12}%`,
                    background: 'var(--fc-primary)',
                    transition: 'width 180ms ease',
                  }}
                />
              </div>
              <Hint>
                {exportPercent !== null
                  ? t('正在加密导出… {percent}%', { percent: exportPercent })
                  : t('正在生成加密备份…')}
              </Hint>
            </div>
          ) : null}
          <Hint>
            {t('密码至少 12 位，UTF-8 不超过 1024 字节；建议使用较长且不重复的密码。备份文件包含恢复密钥，请与密码分开保管。')}
          </Hint>
        </div>
      </BottomSheet>

      {/* 备份生成结果：保存 / 分享 */}
      <BottomSheet
        open={exported !== null}
        title={t('备份已生成')}
        onClose={() => {
          if (!savingOutcome) setExported(null)
        }}
        footer={
          <div style={{ display: 'flex', gap: 10 }}>
            <button
              type='button'
              className='fc-btn'
              style={{ flex: 'none' }}
              disabled={savingOutcome}
              onClick={() => setExported(null)}
            >
              {t('关闭')}
            </button>
            <button
              type='button'
              className='fc-btn is-primary'
              style={{ flex: 1 }}
              disabled={savingOutcome}
              onClick={() => void handleSaveOrShare()}
            >
              {savingOutcome ? t('正在准备…') : t('保存 / 分享')}
            </button>
          </div>
        }
      >
        {exported ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div
              style={{
                background: 'var(--fc-success-soft)',
                color: 'var(--fc-success)',
                borderRadius: 12,
                padding: '12px 14px',
                fontSize: 13,
                fontWeight: 700,
              }}
            >
              {exported.tables.length > 0
                ? t('✅ 已加密备份 {n} 张表（{size}）', {
                    n: exported.tables.length,
                    size: formatBytes(exported.bytes),
                  })
                : t('✅ 已加密备份已生成（{size}）', { size: formatBytes(exported.bytes) })}
            </div>
            <div className='fc-inner-block' style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
                {t('备份文件')}
              </span>
              <span className='fc-mono' style={{ fontSize: 12.5, wordBreak: 'break-all' }}>
                {exported.filename}
              </span>
              {exported.includedKeys.length > 0 ? (
                <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)', marginTop: 2 }}>
                  {t('包含恢复密钥：{keys}', { keys: exported.includedKeys.join(', ') })}
                </span>
              ) : null}
            </div>
            <Hint>
              {t('点击「保存 / 分享」将备份文件保存到本机，或通过系统分享发送到其它应用 / 云盘。')}
            </Hint>
            <DangerNote>
              {t('备份文件包含账号凭证与恢复密钥，整个文件受备份密码保护。请勿把文件与密码存放在同一处。')}
            </DangerNote>
          </div>
        ) : null}
      </BottomSheet>

      {/* 恢复第一步：文件 + 备份密码 */}
      <BottomSheet
        open={formRestore !== null}
        title={t('恢复整库备份')}
        onClose={() => setRestore({ step: 'idle' })}
        footer={
          formRestore ? (
            <div style={{ display: 'flex', gap: 10 }}>
              <button
                type='button'
                className='fc-btn'
                style={{ flex: 'none' }}
                onClick={() => setRestore({ step: 'idle' })}
              >
                {t('取消')}
              </button>
              <button
                type='button'
                className='fc-btn is-danger'
                style={{ flex: 1 }}
                onClick={submitRestoreForm}
              >
                {t('下一步')}
              </button>
            </div>
          ) : null
        }
      >
        {formRestore ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <DangerNote>
              {t('恢复会整体替换「{name}」上的数据，不会更改本机数据。服务器会先保留安全备份，完成后需要重新登录。', {
                name: serverLabel,
              })}
            </DangerNote>
            <InsecureHttpNotice base={server?.base || ''} />
            <div className='fc-inner-block' style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
                {t('备份文件')}
              </span>
              <span className='fc-mono' style={{ fontSize: 12.5, wordBreak: 'break-all' }}>
                {formRestore.file.name}
              </span>
              <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>
                {formatBytes(formRestore.file.size)} ·{' '}
                {backupFileKind(formRestore.file.name) === 'sql'
                  ? t('旧 SQL 备份')
                  : t('加密整库备份')}
              </span>
            </div>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--fc-text-secondary)' }}>
                {t('备份密码')}
              </span>
              <input
                className='fc-input'
                type='password'
                autoComplete='off'
                maxLength={1024}
                value={formRestore.password}
                placeholder={
                  backupFileKind(formRestore.file.name) === 'sql'
                    ? t('旧 SQL 备份可留空')
                    : t('加密备份必填')
                }
                onChange={event =>
                  setRestore({
                    step: 'form',
                    file: formRestore.file,
                    password: event.target.value,
                    error: '',
                  })
                }
                onKeyDown={event => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    submitRestoreForm()
                  }
                }}
              />
            </label>
            {formRestore.error ? (
              <div role='alert' style={{ fontSize: 12.5, color: 'var(--fc-danger)' }}>
                {formRestore.error}
              </div>
            ) : null}
            <Hint>
              {t('支持 .a2ab 加密备份和旧 .sql 文件；旧 SQL 不包含恢复密钥，跨机器导入仍需原机密钥。')}
            </Hint>
          </div>
        ) : null}
      </BottomSheet>

      {/* 恢复第二步：整库整体替换确认 */}
      <BottomSheet
        open={confirmRestore !== null}
        title={t('确认整库恢复')}
        onClose={() =>
          confirmRestore &&
          setRestore({
            step: 'form',
            file: confirmRestore.file,
            password: confirmRestore.password,
            error: '',
          })
        }
        footer={
          confirmRestore ? (
            <div style={{ display: 'flex', gap: 10 }}>
              <button
                type='button'
                className='fc-btn'
                style={{ flex: 'none' }}
                onClick={() =>
                  setRestore({
                    step: 'form',
                    file: confirmRestore.file,
                    password: confirmRestore.password,
                    error: '',
                  })
                }
              >
                {t('取消')}
              </button>
              <button
                type='button'
                className='fc-btn is-danger'
                style={{ flex: 1 }}
                onClick={submitRestoreConfirm}
              >
                {t('确认整体替换并恢复')}
              </button>
            </div>
          ) : null
        }
      >
        {confirmRestore ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <DangerNote title={t('⚠️ 危险操作：整库整体替换')}>
              {t(
                '恢复会把「{name}」上的账号、配置、事件日志、请求记录等全部数据整体替换为这份备份，不会更改本机数据。服务器会先保留安全备份，完成后需要重新登录管理面板。',
                { name: serverLabel },
              )}
            </DangerNote>
            <div className='fc-inner-block' style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 12.5 }}>
                {t('待恢复文件')}：<span className='fc-mono'>{confirmRestore.file.name}</span>
              </span>
              <span style={{ fontSize: 12.5 }}>
                {t('文件大小')}：{formatBytes(confirmRestore.file.size)}
              </span>
              <span style={{ fontSize: 12, color: 'var(--fc-text-tertiary)' }}>
                {t('恢复开始后不可中止，请保持应用在前台并等待完成。')}
              </span>
            </div>
            <Hint>
              {t('密码或文件校验失败时不会替换主库；恢复完成后当前登录态会失效。')}
            </Hint>
          </div>
        ) : null}
      </BottomSheet>
    </>
  )
}
