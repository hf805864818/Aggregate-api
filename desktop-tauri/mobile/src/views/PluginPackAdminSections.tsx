import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { t } from '../core/i18n'
import {
  buildClineOverrides,
  CAPTCHA_POOL_FIELDS,
  clineRowsFrom,
  configurePluginTask,
  fetchCaptchaPool,
  fetchClineHeaders,
  fetchPluginTasks,
  isEnvironmentActionTask,
  isPackAdminAccessDenied,
  latestTaskRunSummary,
  packTaskRows,
  parseTaskTimes,
  pluginTaskRunning,
  runPluginTask,
  sameStringMap,
  saveCaptchaPoolField,
  saveClineHeaders,
  taskActionLabel,
  taskKey,
  validateCaptchaPoolField,
  type CaptchaPoolKey,
  type CaptchaPoolSettings,
  type ClineHeaderRow,
  type ClineHeadersState,
  type PluginTaskRow,
} from '../core/plugins-pack-admin'
import { store } from '../core/store'
import { CommonCard, CommonSwitch, TonalChip } from '../ui/components'
import { GlyphIcon, type IconName } from '../ui/icons'
import type { ProviderWriteProps } from './ProviderPluginsSection'

/**
 * 插件详情里的专属管理面板（S-89，服务器侧）。
 *
 * 只对匹配的已装插件显示（由 `ProviderPluginsSection` 按 provider id 判定）：
 *   · ZCode / ZCode 国际版 → 验证码令牌池节奏（3 项数字 + 范围校验）；
 *   · Cline 免费模型 → Cline 伪装头覆盖表（默认行 / 自定义头 / 还原 / 恢复默认 / 保存）；
 *   · 任意有维护任务的已装插件 → 后台维护任务（环境 CLI 立即执行、周期任务启停 /
 *     执行时刻 / 立即执行 / 最近结果）。签到类任务不在此列（签到页有自己的入口）。
 *
 * 读接口 403/401 画紧凑锁定态；写控件沿用外层的 `writeProps` 与 `locked`。
 */

type Translate = typeof t

function isDenied(error: unknown): boolean {
  return isPackAdminAccessDenied(error)
}

function errorText(error: unknown): string {
  return error instanceof Error && error.message ? error.message : String(error ?? '')
}

function AdminSection({
  icon,
  title,
  trailing,
  children,
}: {
  icon: IconName
  title: string
  trailing?: ReactNode
  children: ReactNode
}) {
  return (
    <div className='fc-plugin-perm-block'>
      <div className='fc-plugin-block-head'>
        <span className='fc-plugin-block-title'>
          <GlyphIcon name={icon} size={14} />
          {title}
        </span>
        {trailing ? <span className='fc-plugin-block-count'>{trailing}</span> : null}
      </div>
      {children}
    </div>
  )
}

function LockedNote({ onGoLogin }: { onGoLogin: () => void }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
      <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>{t('需要管理员会话或管理员 Key')}</span>
      <button type='button' className='fc-btn is-tonal is-sm is-pill' onClick={onGoLogin}>
        {t('用管理员账号登录')}
      </button>
    </div>
  )
}

/* ─── ZCode 验证码令牌池 ─────────────────────────────────── */

export function ZCodeCaptchaPoolSection({
  locked,
  writeProps,
  onGoLogin,
}: {
  locked: boolean
  writeProps: (action: () => void) => ProviderWriteProps
  onGoLogin: () => void
}) {
  const [status, setStatus] = useState<'loading' | 'ready' | 'locked' | 'error'>('loading')
  const [saved, setSaved] = useState<CaptchaPoolSettings>({})
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [busyKey, setBusyKey] = useState('')
  const [error, setError] = useState('')

  const apply = useCallback((next: CaptchaPoolSettings) => {
    setSaved(next)
    const draft: Record<string, string> = {}
    for (const field of CAPTCHA_POOL_FIELDS) {
      const value = next[field.key]
      draft[field.key] = typeof value === 'number' ? String(value) : ''
    }
    setDrafts(draft)
  }, [])

  const load = useCallback((signal?: AbortSignal) => {
    setStatus('loading')
    setError('')
    fetchCaptchaPool(signal)
      .then(value => {
        if (signal?.aborted) return
        apply(value)
        setStatus('ready')
      })
      .catch(cause => {
        if (signal?.aborted) return
        if (isDenied(cause)) {
          setStatus('locked')
          return
        }
        setError(errorText(cause))
        setStatus('error')
      })
  }, [apply])

  useEffect(() => {
    const controller = new AbortController()
    load(controller.signal)
    return () => controller.abort()
  }, [load])

  const commit = async (key: CaptchaPoolKey) => {
    if (locked || busyKey) return
    const raw = drafts[key] ?? ''
    const parsed = validateCaptchaPoolField(key, raw)
    if (!parsed.ok) {
      const field = CAPTCHA_POOL_FIELDS.find(item => item.key === key)
      const message =
        parsed.error.reason === 'empty'
          ? t('请填写{label}', { label: t(field?.label || '') })
          : parsed.error.reason === 'range'
            ? t('{label}必须是 {min} ~ {max} 的整数', { min: parsed.error.min, max: parsed.error.max, label: t(field?.label || '') })
            : t('{label}必须是整数', { label: t(field?.label || '') })
      setError(message)
      store.toast(message, 'danger')
      return
    }
    if (saved[key] === parsed.value) return
    setBusyKey(key)
    setError('')
    try {
      const next = await saveCaptchaPoolField(key, parsed.value)
      apply(next)
      store.toast(t('已保存'), 'success')
    } catch (cause) {
      const message = errorText(cause)
      setError(message)
      store.toast(t('保存失败：{error}', { error: message }), 'danger')
    } finally {
      setBusyKey('')
    }
  }

  return (
    <AdminSection
      icon='shield'
      title={t('验证码令牌池')}
      trailing={status === 'ready' ? <TonalChip tone='success'>{t('已生效')}</TonalChip> : status === 'locked' ? <TonalChip>{t('不可用')}</TonalChip> : null}
    >
      {status === 'loading' ? (
        <div className='fc-plugin-note'>{t('读取中…')}</div>
      ) : status === 'locked' ? (
        <LockedNote onGoLogin={onGoLogin} />
      ) : status === 'error' ? (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
          <span style={{ fontSize: 12.5, color: 'var(--fc-danger)', wordBreak: 'break-word' }}>{error}</span>
          <button type='button' className='fc-btn is-tonal is-sm is-pill' onClick={() => load()}>
            {t('重试')}
          </button>
        </div>
      ) : (
        <>
          {CAPTCHA_POOL_FIELDS.map(field => {
            const fieldLabel = t(field.label)
            const draft = drafts[field.key] ?? ''
            const dirty = draft.trim() !== String(saved[field.key] ?? '')
            return (
              <div key={field.key} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontSize: 13, fontWeight: 600 }}>{fieldLabel}</div>
                    <div style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)', lineHeight: 1.45 }}>
                      {t(field.hint)}
                    </div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flex: 'none' }}>
                    <input
                      type='number'
                      className='fc-input'
                      style={{ width: 96, height: 38, fontSize: 13, textAlign: 'right', padding: '0 10px' }}
                      min={field.min}
                      max={field.max}
                      step={1}
                      disabled={locked || Boolean(busyKey)}
                      value={draft}
                      aria-label={fieldLabel}
                      onChange={event => setDrafts(prev => ({ ...prev, [field.key]: event.target.value }))}
                      onKeyDown={event => {
                        if (event.key === 'Enter') {
                          event.preventDefault()
                          void commit(field.key)
                        }
                      }}
                    />
                    <span style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', minWidth: 28 }}>
                      {t(field.unit)}
                    </span>
                    <button
                      type='button'
                      className='fc-btn is-tonal is-sm is-pill'
                      disabled={locked || Boolean(busyKey) || !dirty}
                      {...writeProps(() => void commit(field.key))}
                    >
                      {busyKey === field.key ? t('保存中…') : t('保存')}
                    </button>
                  </div>
                </div>
              </div>
            )
          })}
          {error ? (
            <div style={{ fontSize: 12, color: 'var(--fc-danger)', wordBreak: 'break-word' }}>{error}</div>
          ) : null}
        </>
      )}
    </AdminSection>
  )
}

/* ─── Cline 伪装头 ───────────────────────────────────────── */

export function ClineHeadersSection({
  locked,
  writeProps,
  onGoLogin,
}: {
  locked: boolean
  writeProps: (action: () => void) => ProviderWriteProps
  onGoLogin: () => void
}) {
  const [status, setStatus] = useState<'loading' | 'ready' | 'locked' | 'error'>('loading')
  const [state, setState] = useState<ClineHeadersState>({ overrides: {}, defaults: {}, effective: {} })
  const [rows, setRows] = useState<ClineHeaderRow[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const apply = useCallback((next: ClineHeadersState) => {
    setState(next)
    setRows(clineRowsFrom(next))
  }, [])

  const load = useCallback((signal?: AbortSignal, quiet = false) => {
    if (!quiet) setStatus('loading')
    setError('')
    fetchClineHeaders(signal)
      .then(value => {
        if (signal?.aborted) return
        apply(value)
        setStatus('ready')
      })
      .catch(cause => {
        if (signal?.aborted) return
        if (isDenied(cause)) {
          setStatus('locked')
          return
        }
        setError(errorText(cause))
        setStatus('error')
      })
  }, [apply])

  useEffect(() => {
    const controller = new AbortController()
    load(controller.signal)
    return () => controller.abort()
  }, [load])

  const ready = status === 'ready'
  const overrides = useMemo(() => buildClineOverrides(rows, state.defaults), [rows, state.defaults])
  const dirty = ready && !sameStringMap(overrides, state.overrides)

  const updateRow = (index: number, patch: Partial<ClineHeaderRow>) => {
    setRows(prev => prev.map((row, i) => (i === index ? { ...row, ...patch } : row)))
  }

  const save = async (nextOverrides: Record<string, string>) => {
    if (locked || busy) return
    setBusy(true)
    setError('')
    try {
      const result = await saveClineHeaders(nextOverrides)
      apply(result)
      store.toast(t('✅ Cline 伪装头已保存'), 'success')
    } catch (cause) {
      const message = errorText(cause)
      setError(message)
      store.toast(t('保存失败：{error}', { error: message }), 'danger')
    } finally {
      setBusy(false)
    }
  }

  return (
    <AdminSection
      icon='sliders'
      title={t('Cline 伪装头')}
      trailing={
        status === 'ready'
          ? <TonalChip tone='success'>{t('已生效')}</TonalChip>
          : status === 'locked'
            ? <TonalChip>{t('不可用')}</TonalChip>
            : null
      }
    >
      {status === 'loading' ? (
        <div className='fc-plugin-note'>{t('读取中…')}</div>
      ) : status === 'locked' ? (
        <LockedNote onGoLogin={onGoLogin} />
      ) : status === 'error' ? (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
          <span style={{ fontSize: 12.5, color: 'var(--fc-danger)', wordBreak: 'break-word' }}>{error}</span>
          <button type='button' className='fc-btn is-tonal is-sm is-pill' onClick={() => load()}>
            {t('重试')}
          </button>
        </div>
      ) : (
        <>
          {rows.map((row, index) => (
            <div key={`${row.isDefault ? 'd' : 'c'}:${index}`} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <input
                className='fc-input fc-mono'
                style={{ width: 136, flex: 'none', height: 36, fontSize: 12, padding: '0 8px' }}
                value={row.key}
                readOnly={row.isDefault}
                disabled={locked || busy}
                placeholder='X-Custom-Header'
                aria-label={t('头名')}
                onChange={event => updateRow(index, { key: event.target.value })}
              />
              <input
                className='fc-input fc-mono'
                style={{ flex: 1, minWidth: 0, height: 36, fontSize: 12, padding: '0 8px' }}
                value={row.value}
                disabled={locked || busy}
                placeholder={row.isDefault ? t('值（留空 = 不发送）') : t('值')}
                aria-label={t('头值')}
                onChange={event => updateRow(index, { value: event.target.value })}
              />
              <button
                type='button'
                className='fc-btn is-sm is-pill'
                disabled={locked || busy}
                onClick={() => {
                  if (row.isDefault) {
                    updateRow(index, { value: state.defaults[row.key] ?? '' })
                  } else {
                    setRows(prev => prev.filter((_, i) => i !== index))
                  }
                }}
              >
                {row.isDefault ? t('还原') : t('删除')}
              </button>
            </div>
          ))}
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
            <button
              type='button'
              className='fc-btn is-tonal is-sm is-pill'
              disabled={locked || busy}
              onClick={() => setRows(prev => [...prev, { key: '', value: '', isDefault: false }])}
            >
              {t('添加自定义头')}
            </button>
            <span style={{ flex: 1 }} />
            <button
              type='button'
              className='fc-btn is-sm is-pill'
              disabled={locked || busy || Object.keys(state.overrides).length === 0}
              {...writeProps(() => void save({}))}
            >
              {t('恢复默认')}
            </button>
            <button
              type='button'
              className='fc-btn is-primary is-sm is-pill'
              disabled={locked || busy || !dirty}
              {...writeProps(() => void save(overrides))}
            >
              {busy ? t('保存中…') : t('保存')}
            </button>
          </div>
          {error ? (
            <div style={{ fontSize: 12, color: 'var(--fc-danger)', wordBreak: 'break-word' }}>{error}</div>
          ) : null}
        </>
      )}
    </AdminSection>
  )
}

/* ─── 后台维护任务（含环境 CLI 立即执行）──────────────────── */

export function PluginPackTasksSection({
  providerIds,
  locked,
  writeProps,
  onGoLogin,
}: {
  providerIds: string[]
  locked: boolean
  writeProps: (action: () => void) => ProviderWriteProps
  onGoLogin: () => void
}) {
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [rows, setRows] = useState<PluginTaskRow[]>([])
  const [busyKey, setBusyKey] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [timesDraft, setTimesDraft] = useState<Record<string, string>>({})
  const aliveRef = useRef(true)

  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
    }
  }, [])

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const all = await fetchPluginTasks(signal)
      if (!aliveRef.current || signal?.aborted) return
      setRows(packTaskRows(all, providerIds))
      setStatus('ready')
      setError('')
    } catch (cause) {
      if (signal?.aborted) return
      if (isDenied(cause)) {
        setRows([])
        setStatus('ready')
        return
      }
      setError(errorText(cause))
      setStatus('error')
    }
  }, [providerIds])

  useEffect(() => {
    const controller = new AbortController()
    setStatus('loading')
    void load(controller.signal)
    return () => controller.abort()
  }, [load])

  const anyRunning = rows.some(pluginTaskRunning)
  useEffect(() => {
    if (!anyRunning) return
    const timer = window.setInterval(() => {
      if (!document.hidden) void load()
    }, 2500)
    return () => window.clearInterval(timer)
  }, [anyRunning, load])

  const execute = async (row: PluginTaskRow, settings?: { enabled?: boolean; times?: string[] }) => {
    if (locked) return onGoLogin()
    const key = taskKey(row)
    if (busyKey || row.unavailable || (!settings && pluginTaskRunning(row))) return
    setBusyKey(key)
    setError('')
    setNotice('')
    try {
      if (settings) {
        const next = await configurePluginTask(row.provider, row.task.id, settings)
        if (aliveRef.current) {
          setRows(packTaskRows(next, providerIds))
          if (settings.times) {
            setTimesDraft(prev => {
              const copy = { ...prev }
              delete copy[key]
              return copy
            })
          }
        }
      } else {
        const result = await runPluginTask(row.provider, row.task.id)
        if (aliveRef.current && result?.accepted === true) {
          setNotice(t('已开始执行，结果会自动更新。'))
        }
        await load()
      }
    } catch (cause) {
      if (aliveRef.current) setError(errorText(cause))
    } finally {
      if (aliveRef.current) setBusyKey('')
    }
  }

  if (status === 'loading' && rows.length === 0) return null
  if (status === 'error' && rows.length === 0) {
    return (
      <AdminSection icon='clock' title={t('后台维护任务')}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
          <span style={{ fontSize: 12.5, color: 'var(--fc-danger)', wordBreak: 'break-word' }}>{error}</span>
          <button type='button' className='fc-btn is-tonal is-sm is-pill' onClick={() => void load()}>
            {t('重试')}
          </button>
        </div>
      </AdminSection>
    )
  }
  if (rows.length === 0) return null

  const envActions = rows.filter(isEnvironmentActionTask)
  const periodicTasks = rows.filter(row => !isEnvironmentActionTask(row))

  return (
    <>
      {error || notice ? (
        <div style={{ fontSize: 12.5, color: error ? 'var(--fc-danger)' : 'var(--fc-text-secondary)', wordBreak: 'break-word' }}>
          {error || notice}
        </div>
      ) : null}

      {envActions.length > 0 ? (
        <AdminSection icon='terminal' title={t('运行环境')}>
          {envActions.map(row => {
            const key = taskKey(row)
            const running = pluginTaskRunning(row) || busyKey === key
            const disabled = Boolean(busyKey) || Boolean(row.unavailable)
            const summary = latestTaskRunSummary(row, running, t)
            return (
              <div key={key} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                  <span style={{ fontSize: 13, fontWeight: 600 }}>{t(row.task.label)}</span>
                  <button
                    type='button'
                    className='fc-btn is-tonal is-sm is-pill'
                    disabled={disabled || running}
                    {...writeProps(() => void execute(row))}
                  >
                    {taskActionLabel(row, running, t)}
                  </button>
                </div>
                <div style={{ fontSize: 12, color: summary.isError ? 'var(--fc-danger)' : 'var(--fc-text-secondary)', wordBreak: 'break-word', whiteSpace: 'pre-wrap' }}>
                  {summary.text}
                </div>
              </div>
            )
          })}
        </AdminSection>
      ) : null}

      {periodicTasks.length > 0 ? (
        <AdminSection icon='clock' title={t('后台维护任务')}>
          {periodicTasks.map(row => {
            const key = taskKey(row)
            const running = pluginTaskRunning(row) || busyKey === key
            const disabled = Boolean(busyKey) || Boolean(row.unavailable)
            const latest = row.runs.reduce((at, run) => Math.max(at, run.lastRunAt || 0), row.operation?.at || 0)
            const draft = timesDraft[key] ?? row.task.times.join(', ')
            return (
              <div key={key} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <CommonSwitch
                    checked={row.task.enabled}
                    disabled={disabled}
                    locked={locked}
                    onChange={enabled => void execute(row, { enabled })}
                  />
                  <span style={{ fontSize: 13, fontWeight: 600, flex: 1, minWidth: 0, wordBreak: 'break-word' }}>
                    {t(row.task.label)}
                  </span>
                  <button
                    type='button'
                    className='fc-btn is-tonal is-sm is-pill'
                    disabled={disabled || running}
                    {...writeProps(() => void execute(row))}
                  >
                    {running ? t('执行中…') : t('立即执行')}
                  </button>
                </div>
                {row.task.times.length > 0 ? (
                  <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                    <input
                      className='fc-input'
                      style={{ flex: 1, minWidth: 120, height: 36, fontSize: 12.5, padding: '0 10px' }}
                      aria-label={t('执行时刻')}
                      disabled={disabled}
                      value={draft}
                      onChange={event => {
                        const value = event.currentTarget.value
                        setTimesDraft(prev => ({ ...prev, [key]: value }))
                      }}
                    />
                    <span style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
                      UTC {row.task.utcOffsetMinutes >= 0 ? '+' : ''}{row.task.utcOffsetMinutes / 60}
                    </span>
                    <button
                      type='button'
                      className='fc-btn is-tonal is-sm is-pill'
                      disabled={disabled || timesDraft[key] === undefined}
                      {...writeProps(() =>
                        void execute(row, { times: parseTaskTimes(timesDraft[key] ?? row.task.times.join(',')) }),
                      )}
                    >
                      {t('保存')}
                    </button>
                  </div>
                ) : row.task.intervalMs ? (
                  <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>
                    {t('执行间隔：{seconds} 秒', { seconds: row.task.intervalMs / 1000 })}
                  </div>
                ) : null}
                {row.unavailable ? (
                  <div style={{ fontSize: 12, color: 'var(--fc-danger)', wordBreak: 'break-word' }}>{row.unavailable}</div>
                ) : null}
                {row.operation?.error ? (
                  <div style={{ fontSize: 12, color: 'var(--fc-danger)', wordBreak: 'break-word' }}>{row.operation.error}</div>
                ) : null}
                {row.runs.length > 0 ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                    <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
                      {t('最近执行结果')}{latest > 0 ? ` · ${new Date(latest).toLocaleString()}` : ''}
                    </div>
                    {row.runs.slice(0, 6).map(run => (
                      <div key={run.account} style={{ fontSize: 12, color: 'var(--fc-text-secondary)', wordBreak: 'break-word' }}>
                        <span>{run.name || run.account}</span> · {run.running ? t('执行中…') : run.error || run.result || t('尚未执行')}
                      </div>
                    ))}
                  </div>
                ) : (
                  <div style={{ fontSize: 12, color: 'var(--fc-text-tertiary)' }}>
                    {running ? t('执行中…') : row.unavailable || row.operation?.error ? t('结果未确认') : t('尚未执行')}
                  </div>
                )}
              </div>
            )
          })}
        </AdminSection>
      ) : null}
    </>
  )
}

/** 供 ProviderPluginsSection 使用的类型导出（避免两处各写一份 translate 签名）。 */
export type { Translate }
