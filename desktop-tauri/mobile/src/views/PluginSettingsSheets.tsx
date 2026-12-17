import { useCallback, useEffect, useMemo, useState } from 'react'
import { ApiError } from '../core/client'
import { t } from '../core/i18n'
import {
  fetchPluginCapacity,
  fetchPluginSettings,
  fetchUpdateProxyPool,
  fetchUpdateProxy,
  savePluginCapacity,
  savePluginSettings,
  saveUpdateProxy,
  type PluginCapacitySettings,
  type PluginCapacitySnapshot,
  type PluginSettings,
  type ProxyPoolItem,
  type UpdateProxyDescription,
} from '../core/api-plugin-settings'
import {
  buildCapacitySettings,
  buildProxyChoices,
  CAPACITY_FIELDS,
  capacityDraftFrom,
  capacitySettingsEqual,
  CHECK_INTERVAL_MAX,
  CHECK_INTERVAL_MIN,
  normalizeCapacitySettings,
  proxyDisplayLabel,
  proxyPayloadForChoice,
  validateCapacityDraft,
  validateCheckInterval,
  type CapacityDraft,
  type CapacityFieldKey,
  type PluginSettingsMode,
} from '../core/plugins-settings-model'
import {
  bunRuntimeDirty,
  bunRuntimeSaveEnabled,
  bunSourceLabel,
  fetchBunRuntime,
  fetchScriptOperation,
  formatBunRuntimeBadge,
  isBunRuntimeUnsupported,
  isEmbeddedScriptEngine,
  normalizeBunRuntime,
  saveBunRuntime,
  testBunRuntime,
  validateBunCustomPath,
  waitBunRuntimeSwitch,
  type ScriptBunMode,
  type ScriptRuntimeState,
} from '../core/plugins-bun'
import { store } from '../core/store'
import {
  BottomSheet,
  CommonCard,
  CommonSwitch,
  EmptyBlock,
  ListItem,
  SectionHeader,
  SegmentedControl,
  TonalChip,
} from '../ui/components'
import { GlyphIcon } from '../ui/icons'
import { PickerSheet, type PickerOption } from '../ui/pickers'

/**
 * 设置 → 插件：四个写能力弹层（N-16 + S-88）。
 *
 *   · PluginCheckPlanSheet  → 检查计划（跟随软件 / 单独设置、自动检查开关、间隔 1–1440）
 *   · PluginCapacitySheet   → 运行容量（自动 / 手动、字段边界同后端 `validate`、修订号乐观锁）
 *   · PluginProxySheet      → 出网代理（系统代理 / 直连 / 代理池条目）
 *   · PluginBunRuntimeSheet → Bun 运行环境（软件托管 / 系统已安装 / 手动指定路径、检测、保存并切换）
 *
 * 统一约定：
 *   · 进入即读；读路径 401/403 画**锁定态**（不发红字、给「用管理员账号登录」），
 *     与 `SettingsView` 的 `pluginLocked` 同一口径；
 *   · 写动作只在 `editable` 且非锁定时可点；服务端 `write_denied` 仍是最终闸门；
 *   · 选项 / 开关即时保存，输入项显式点「保存」；保存后 `store.toast` 播报，
 *     `saved === false` 如实提醒「写入磁盘失败，重启后恢复」。
 */

type LoadStatus = 'loading' | 'ready' | 'locked' | 'error'

function isAccessDenied(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 401 || error.status === 403)
}

function errorText(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) return error.message
  return fallback
}

function SheetLocked({ onLogin }: { onLogin: () => void }) {
  return (
    <CommonCard>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <span className='fc-list-icon-well'>
          <GlyphIcon name='shield' size={18} />
        </span>
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ fontSize: 14, fontWeight: 600 }}>{t('这些设置需要管理员会话或管理员 Key')}</div>
          <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', marginTop: 2 }}>
            {t('用管理员账号登录后即可在手机上修改。')}
          </div>
        </div>
      </div>
      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
        <button type='button' className='fc-btn is-primary is-sm is-pill' onClick={onLogin}>
          {t('用管理员账号登录')}
        </button>
      </div>
    </CommonCard>
  )
}

function SheetCloseFooter({ onClose }: { onClose: () => void }) {
  return (
    <button type='button' className='fc-btn' style={{ width: '100%' }} onClick={onClose}>
      {t('关闭')}
    </button>
  )
}

function LoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <EmptyBlock
      icon='alert'
      title={message}
      action={
        <button type='button' className='fc-btn is-tonal is-sm is-pill' onClick={onRetry}>
          {t('重试')}
        </button>
      }
    />
  )
}

function ReadOnlyNote() {
  return (
    <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
      {t('需要管理员会话或管理员 Key')}
    </div>
  )
}

/* ─── 检查计划 ─────────────────────────────────────────────── */

export function PluginCheckPlanSheet({
  editable,
  onClose,
}: {
  editable: boolean
  onClose: () => void
}) {
  const [status, setStatus] = useState<LoadStatus>('loading')
  const [settings, setSettings] = useState<PluginSettings | null>(null)
  const [draft, setDraft] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback((signal?: AbortSignal) => {
    setStatus('loading')
    setError('')
    fetchPluginSettings(signal)
      .then(value => {
        if (signal?.aborted) return
        setSettings(value)
        setDraft(String(value.interval))
        setStatus('ready')
      })
      .catch(cause => {
        if (signal?.aborted) return
        if (isAccessDenied(cause)) {
          setStatus('locked')
          return
        }
        setError(errorText(cause, t('读取插件设置失败')))
        setStatus('error')
      })
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    load(controller.signal)
    return () => controller.abort()
  }, [load])

  const save = async (patch: Parameters<typeof savePluginSettings>[0], okText: string) => {
    if (!editable || busy || !settings) return
    setBusy(true)
    try {
      const result = await savePluginSettings(patch)
      setSettings(result)
      setDraft(String(result.interval))
      if (result.saved === false) {
        store.toast(t('设置已生效，但写入磁盘失败（重启后会恢复原设置）'), 'danger')
      } else {
        store.toast(okText, 'success')
      }
    } catch (cause) {
      store.toast(t('保存失败：{error}', { error: errorText(cause, t('保存失败')) }), 'danger')
    } finally {
      setBusy(false)
    }
  }

  const saveInterval = async () => {
    if (!editable || busy || !settings) return
    const parsed = validateCheckInterval(draft)
    if (!parsed.ok) {
      store.toast(t('检查间隔必须是 {min} ~ {max} 分钟', { min: CHECK_INTERVAL_MIN, max: CHECK_INTERVAL_MAX }), 'danger')
      return
    }
    if (parsed.value === settings.interval) return
    await save({ interval: parsed.value }, t('插件设置已保存'))
  }

  const mode = settings?.checkMode || 'follow'
  const modeOptions: ReadonlyArray<{ id: PluginSettingsMode; label: string }> = [
    { id: 'follow', label: t('跟随软件') },
    { id: 'custom', label: t('单独设置') },
  ]

  return (
    <BottomSheet
      open
      title={t('检查计划')}
      onClose={onClose}
      footer={<SheetCloseFooter onClose={onClose} />}
    >
      {status === 'loading' ? (
        <EmptyBlock icon='clock' title={t('读取中…')} />
      ) : status === 'locked' ? (
        <SheetLocked onLogin={() => store.openAuth()} />
      ) : status === 'error' || !settings ? (
        <LoadError message={error || t('读取插件设置失败')} onRetry={() => load()} />
      ) : (
        <>
          <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)', lineHeight: 1.55, padding: '0 4px' }}>
            {t('默认跟随软件的自动检查和间隔。关闭自动检查后暂停插件自动更新；手动检查、安装和更新不受影响。')}
          </div>
          <SectionHeader title={t('检查计划')} />
          <CommonCard>
            <SegmentedControl
              inCard
              options={modeOptions}
              value={mode}
              onChange={next => {
                if (busy || !editable || next === mode) return
                void save({ checkMode: next }, t('插件设置已保存'))
              }}
            />
            {mode === 'custom' ? (
              <>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                  <span style={{ fontSize: 13.5, fontWeight: 600 }}>{t('自动检查更新')}</span>
                  <CommonSwitch
                    checked={settings.autoCheck}
                    disabled={busy || !editable}
                    onChange={next => void save({ autoCheck: next }, t('插件设置已保存'))}
                  />
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>
                    {t('检查间隔（分钟）')}
                  </span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <input
                      type='number'
                      className='fc-input'
                      min={CHECK_INTERVAL_MIN}
                      max={CHECK_INTERVAL_MAX}
                      step={1}
                      style={{ width: 120, flex: 'none' }}
                      disabled={busy || !editable || !settings.autoCheck}
                      value={draft}
                      aria-label={t('检查间隔（分钟）')}
                      onChange={event => setDraft(event.target.value)}
                      onKeyDown={event => {
                        if (event.key === 'Enter') {
                          event.preventDefault()
                          void saveInterval()
                        }
                      }}
                    />
                    <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)', flex: 1 }}>
                      {t('分钟（{min} ~ {max}）', { min: CHECK_INTERVAL_MIN, max: CHECK_INTERVAL_MAX })}
                    </span>
                    <button
                      type='button'
                      className='fc-btn is-tonal is-sm is-pill'
                      disabled={busy || !editable || !settings.autoCheck || Number(draft) === settings.interval}
                      onClick={() => void saveInterval()}
                    >
                      {t('保存')}
                    </button>
                  </div>
                </div>
              </>
            ) : (
              <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)' }}>
                {settings.autoCheck
                  ? t('当前：自动检查开启，每 {n} 分钟', { n: settings.interval })
                  : t('当前：自动检查关闭')}
              </div>
            )}
            {!editable ? <ReadOnlyNote /> : null}
          </CommonCard>
        </>
      )}
    </BottomSheet>
  )
}

/* ─── 运行容量 ─────────────────────────────────────────────── */

const MIB = 1024 * 1024

export function PluginCapacitySheet({
  editable,
  onClose,
}: {
  editable: boolean
  onClose: () => void
}) {
  const [status, setStatus] = useState<LoadStatus>('loading')
  const [snapshot, setSnapshot] = useState<PluginCapacitySnapshot | null>(null)
  const [draft, setDraft] = useState<CapacityDraft | null>(null)
  const [modeDraft, setModeDraft] = useState<'auto' | 'manual'>('auto')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const applySnapshot = useCallback((next: PluginCapacitySnapshot) => {
    setSnapshot(next)
    const normalized = normalizeCapacitySettings(next.settings)
    setDraft(capacityDraftFrom(normalized))
    setModeDraft(normalized.mode)
  }, [])

  const load = useCallback((signal?: AbortSignal) => {
    setStatus('loading')
    setError('')
    fetchPluginCapacity(signal)
      .then(value => {
        if (signal?.aborted) return
        applySnapshot(value)
        setStatus('ready')
      })
      .catch(cause => {
        if (signal?.aborted) return
        if (isAccessDenied(cause)) {
          setStatus('locked')
          return
        }
        setError(errorText(cause, t('读取运行容量失败')))
        setStatus('error')
      })
  }, [applySnapshot])

  useEffect(() => {
    const controller = new AbortController()
    load(controller.signal)
    return () => controller.abort()
  }, [load])

  const baseSettings = useMemo<PluginCapacitySettings | null>(
    () => (snapshot ? normalizeCapacitySettings(snapshot.settings) : null),
    [snapshot],
  )

  const dirty = useMemo(() => {
    if (!draft || !baseSettings) return false
    if (modeDraft !== baseSettings.mode) return true
    return CAPACITY_FIELDS.some(field => draft[field.key].trim() !== String(baseSettings[field.key]))
  }, [draft, baseSettings, modeDraft])

  const patchField = (key: CapacityFieldKey, value: string) => {
    setDraft(prev => (prev ? { ...prev, [key]: value } : prev))
  }

  const save = async () => {
    if (!editable || busy || !draft || !snapshot || !baseSettings) return
    if (!snapshot.revision) {
      setError(t('读取运行容量失败'))
      return
    }
    const parsed = validateCapacityDraft(draft)
    if (!parsed.ok) {
      const field = CAPACITY_FIELDS.find(item => item.key === parsed.error.key)
      const label = field ? t(field.label) : parsed.error.key
      const message =
        parsed.error.reason === 'memory'
          ? t('运行内存必须为自动，或在 128～262144 MiB 之间')
          : parsed.error.reason === 'range'
            ? t('{label}必须在 {min}～{max} 之间', {
                label,
                min: parsed.error.min ?? field?.min ?? 0,
                max: parsed.error.max ?? field?.max ?? 0,
              })
            : t('{label}必须是整数', { label })
      setError(message)
      store.toast(message, 'danger')
      return
    }
    setBusy(true)
    setError('')
    try {
      const next = buildCapacitySettings(baseSettings, { ...parsed.fields, mode: modeDraft })
      const result = await savePluginCapacity(next, snapshot.revision)
      applySnapshot(result)
      store.toast(t('运行容量已保存'), 'success')
    } catch (cause) {
      const message = errorText(cause, t('保存失败'))
      setError(message)
      store.toast(t('保存失败：{error}', { error: message }), 'danger')
    } finally {
      setBusy(false)
    }
  }

  const effective = snapshot?.effective
  const usage = snapshot?.usage
  const modeOptions: ReadonlyArray<{ id: 'auto' | 'manual'; label: string }> = [
    { id: 'auto', label: t('自动管理') },
    { id: 'manual', label: t('手动设置') },
  ]

  return (
    <BottomSheet
      open
      title={t('运行容量')}
      onClose={onClose}
      footer={
        <div style={{ display: 'flex', gap: 8 }}>
          <button
            type='button'
            className='fc-btn is-primary'
            style={{ flex: 1 }}
            disabled={!editable || busy || !dirty || status !== 'ready'}
            onClick={() => void save()}
          >
            {busy ? t('保存中') : t('保存')}
          </button>
          <button type='button' className='fc-btn' style={{ flex: 'none', padding: '0 18px' }} onClick={onClose}>
            {t('关闭')}
          </button>
        </div>
      }
    >
      {status === 'loading' ? (
        <EmptyBlock icon='activity' title={t('读取中…')} />
      ) : status === 'locked' ? (
        <SheetLocked onLogin={() => store.openAuth()} />
      ) : status === 'error' || !snapshot || !draft ? (
        <LoadError message={error || t('读取运行容量失败')} onRetry={() => load()} />
      ) : (
        <>
          <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)', lineHeight: 1.55, padding: '0 4px' }}>
            {t('自动管理按运行内存预算调节容量；手动设置仍保留内存保护和上游账号限制。')}
          </div>
          <CommonCard>
            <SegmentedControl
              inCard
              options={modeOptions}
              value={modeDraft}
              onChange={next => {
                if (busy || !editable) return
                setModeDraft(next)
              }}
            />
            {effective && usage ? (
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: '1fr auto',
                  rowGap: 6,
                  columnGap: 16,
                  fontSize: 12.5,
                  color: 'var(--fc-text-secondary)',
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                <span>{t('正在处理')}</span>
                <span>{usage.requests ?? 0} / {effective.conversations ?? 0}</span>
                <span>{t('排队中')}</span>
                <span>{usage.queued ?? 0}</span>
                <span>{t('后台任务')}</span>
                <span>{usage.background ?? 0} / {effective.background ?? 0}</span>
                <span>{t('运行内存')}</span>
                <span>
                  {Math.ceil((usage.memoryBytes ?? 0) / MIB)} / {Math.floor((effective.memoryBytes ?? 0) / MIB)} MiB
                </span>
              </div>
            ) : null}
            {effective?.memoryPressure || effective?.cpuPressure ? (
              <div style={{ fontSize: 12.5, color: 'var(--fc-warning, var(--fc-text-secondary))' }}>
                {t('当前资源紧张，已暂停启动新的后台和图片任务。')}
              </div>
            ) : null}
            {snapshot.error ? (
              <div style={{ fontSize: 12.5, color: 'var(--fc-danger)' }}>{snapshot.error}</div>
            ) : null}
          </CommonCard>

          {modeDraft === 'manual' ? (
            <>
              <SectionHeader title={t('手动设置')} />
              <CommonCard>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                  {CAPACITY_FIELDS.map(field => (
                    <label
                      key={field.key}
                      style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}
                    >
                      <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>
                        {t(field.label)}
                      </span>
                      <input
                        type='number'
                        className='fc-input'
                        min={field.min}
                        max={field.max}
                        step={1}
                        disabled={busy || !editable}
                        value={draft[field.key]}
                        aria-label={t(field.label)}
                        onChange={event => patchField(field.key, event.target.value)}
                      />
                    </label>
                  ))}
                </div>
                <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', lineHeight: 1.5 }}>
                  {t('运行内存填 0 表示自动；降低并发上限不会主动中断请求，降低内存预算可能影响后续分配。')}
                </div>
                {!editable ? <ReadOnlyNote /> : null}
              </CommonCard>
            </>
          ) : null}

          {error ? (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
              <span style={{ fontSize: 12.5, color: 'var(--fc-danger)', wordBreak: 'break-word' }}>{error}</span>
              <button type='button' className='fc-btn is-tonal is-sm is-pill' onClick={() => load()}>
                {t('重新读取')}
              </button>
            </div>
          ) : null}
        </>
      )}
    </BottomSheet>
  )
}

/* ─── 出网代理 ─────────────────────────────────────────────── */

export function PluginProxySheet({
  editable,
  onClose,
}: {
  editable: boolean
  onClose: () => void
}) {
  const [status, setStatus] = useState<LoadStatus>('loading')
  const [proxy, setProxy] = useState<UpdateProxyDescription | null | undefined>(undefined)
  const [pool, setPool] = useState<ProxyPoolItem[] | null>(null)
  const [poolError, setPoolError] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [pickerOpen, setPickerOpen] = useState(false)

  const load = useCallback((signal?: AbortSignal) => {
    setStatus('loading')
    setError('')
    setPoolError('')
    void Promise.allSettled([fetchUpdateProxy(signal), fetchUpdateProxyPool(signal)]).then(([proxyRes, poolRes]) => {
      if (signal?.aborted) return
      if (proxyRes.status === 'fulfilled') {
        setProxy(proxyRes.value.proxy ?? null)
        setStatus('ready')
      } else if (isAccessDenied(proxyRes.reason)) {
        setStatus('locked')
        return
      } else {
        setError(errorText(proxyRes.reason, t('读取出网代理失败')))
        setStatus('error')
        return
      }
      if (poolRes.status === 'fulfilled') {
        setPool(poolRes.value)
      } else {
        setPool([])
        setPoolError(errorText(poolRes.reason, t('代理列表读取失败')))
      }
    })
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    load(controller.signal)
    return () => controller.abort()
  }, [load])

  const pick = useMemo(
    () => buildProxyChoices(proxy ?? null, pool, t),
    [proxy, pool],
  )
  const pickerOptions: PickerOption[] = useMemo(
    () => pick.choices.map(choice => ({
      value: choice.value,
      label: choice.label,
      disabled: choice.disabled,
    })),
    [pick.choices],
  )

  const choose = async (next: string) => {
    if (!editable || busy || next === pick.current) return
    const payload = proxyPayloadForChoice(next)
    if (payload === undefined) return
    setBusy(true)
    setError('')
    try {
      const result = await saveUpdateProxy(payload)
      setProxy(result.proxy ?? null)
      if (result.saved === false) {
        store.toast(t('出网线路已切换，但写入磁盘失败（重启后会恢复原线路）'), 'danger')
      } else if (next === '') {
        store.toast(t('✅ 更新出网已切换为系统代理'), 'success')
      } else if (next === '__proxy_direct__') {
        store.toast(t('✅ 更新出网已切换为直连'), 'success')
      } else {
        store.toast(t('✅ 更新出网已切换为 {label}', { label: result.proxy?.label || t('指定代理') }), 'success')
      }
    } catch (cause) {
      const message = errorText(cause, t('保存失败'))
      setError(message)
      store.toast(t('保存失败：{error}', { error: message }), 'danger')
    } finally {
      setBusy(false)
    }
  }

  const currentLabel = proxy === undefined ? '—' : proxyDisplayLabel(proxy, t)

  return (
    <BottomSheet
      open
      title={t('出网代理')}
      onClose={onClose}
      footer={<SheetCloseFooter onClose={onClose} />}
    >
      {status === 'loading' ? (
        <EmptyBlock icon='globe' title={t('读取中…')} />
      ) : status === 'locked' ? (
        <SheetLocked onLogin={() => store.openAuth()} />
      ) : status === 'error' ? (
        <LoadError message={error || t('读取出网代理失败')} onRetry={() => load()} />
      ) : (
        <>
          <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)', lineHeight: 1.55, padding: '0 4px' }}>
            {t('与软件更新共用出网代理，修改任意一处都会同步生效。')}
          </div>
          <ListItem
            icon='globe'
            title={t('更新出网代理')}
            subtitle={currentLabel}
            chevron={editable && !busy}
            trailing={
              !editable ? <ReadOnlyNote /> : pick.broken ? <TonalChip tone='warning'>{t('解析失败')}</TonalChip> : null
            }
            onClick={editable && !busy ? () => setPickerOpen(true) : undefined}
          />
          {pick.broken ? (
            <div className='fc-plugin-note' style={{ display: 'flex', alignItems: 'flex-start', gap: 6 }}>
              <GlyphIcon name='alert' size={14} />
              <span style={{ wordBreak: 'break-word' }}>{pick.error}</span>
            </div>
          ) : null}
          {poolError ? (
            <div className='fc-plugin-note' style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <GlyphIcon name='alert' size={14} />
              <span>{t('代理列表读取失败：{error}', { error: poolError })}</span>
            </div>
          ) : null}
          {pool !== null && pool.length === 0 && !poolError ? (
            <div className='fc-plugin-note'>{t('还没有代理（去「网络代理」页添加）')}</div>
          ) : null}
          {error ? (
            <div style={{ fontSize: 12.5, color: 'var(--fc-danger)', wordBreak: 'break-word' }}>{error}</div>
          ) : null}
          {!editable ? <ReadOnlyNote /> : null}
        </>
      )}
      <PickerSheet
        open={pickerOpen}
        title={t('出网代理')}
        options={pickerOptions}
        value={pick.current}
        onSelect={value => void choose(value)}
        onClose={() => setPickerOpen(false)}
      />
    </BottomSheet>
  )
}

/* ─── Bun 运行环境 ─────────────────────────────────────────── */

export function PluginBunRuntimeSheet({
  editable,
  onClose,
}: {
  editable: boolean
  onClose: () => void
}) {
  const [status, setStatus] = useState<LoadStatus | 'unsupported'>('loading')
  const [runtime, setRuntime] = useState<ScriptRuntimeState | null>(null)
  const [mode, setMode] = useState<ScriptBunMode>('managed')
  const [customPath, setCustomPath] = useState('')
  const [testing, setTesting] = useState(false)
  const [saving, setSaving] = useState(false)
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err' | 'info'; message: string } | null>(null)
  const [error, setError] = useState('')

  const applyRuntime = useCallback((next: ScriptRuntimeState) => {
    setRuntime(next)
    setMode(next.mode || 'managed')
    setCustomPath(next.customPath || '')
  }, [])

  const load = useCallback((signal?: AbortSignal) => {
    setStatus('loading')
    setError('')
    fetchBunRuntime(signal)
      .then(value => {
        if (signal?.aborted) return
        applyRuntime(value)
        setStatus('ready')
      })
      .catch(cause => {
        if (signal?.aborted) return
        if (isAccessDenied(cause)) {
          setStatus('locked')
          return
        }
        if (isBunRuntimeUnsupported(cause)) {
          setStatus('unsupported')
          return
        }
        setError(errorText(cause, t('读取 Bun 运行环境失败')))
        setStatus('error')
      })
  }, [applyRuntime])

  useEffect(() => {
    const controller = new AbortController()
    load(controller.signal)
    return () => controller.abort()
  }, [load])

  const busy = status === 'loading' || testing || saving
  const dirty = bunRuntimeDirty(runtime, mode, customPath)
  const saveEnabled = bunRuntimeSaveEnabled(runtime, mode, customPath)

  const handleTest = async () => {
    if (!editable || busy) return
    const validation = validateBunCustomPath(mode, customPath)
    if (!validation.ok) {
      setFeedback({ kind: 'err', message: t('请先填写本机 Bun 的绝对路径') })
      return
    }
    setTesting(true)
    setFeedback(null)
    try {
      const result = await testBunRuntime(mode, customPath.trim())
      if (result.message) {
        setFeedback({ kind: 'info', message: result.message })
      } else {
        setFeedback({
          kind: 'ok',
          message: t('检测通过：Bun {version}（{path}）', {
            version: result.version || '',
            path: result.path || '',
          }),
        })
      }
    } catch (cause) {
      setFeedback({ kind: 'err', message: errorText(cause, t('检测失败')) })
    } finally {
      setTesting(false)
    }
  }

  const handleSave = async () => {
    if (!editable || busy) return
    const validation = validateBunCustomPath(mode, customPath)
    if (!validation.ok) {
      setFeedback({ kind: 'err', message: t('请先填写本机 Bun 的绝对路径') })
      return
    }
    setSaving(true)
    setFeedback(null)
    try {
      const result = await saveBunRuntime(mode, customPath.trim())
      if (result.runtime) applyRuntime(normalizeBunRuntime(result.runtime))
      if (result.saved === false) {
        store.toast(t('设置已生效，但写入磁盘失败（重启后会恢复原设置）'), 'danger')
      } else if (result.overriddenByEnv) {
        store.toast(
          t('配置已保存，当前仍由环境变量 {env} 生效', { env: runtime?.envVar || 'AGENT2API_BUN_PATH' }),
          'success',
        )
      } else if (result.reloaded && result.operation) {
        store.toast(t('已保存，正在切换到新的 Bun 运行环境…'), 'success')
        const settled = await waitBunRuntimeSwitch(result.operation, signal => fetchScriptOperation(signal))
        if (settled.state === 'failed') {
          setFeedback({ kind: 'err', message: settled.operation.error || t('切换 Bun 运行环境失败') })
        } else if (settled.state === 'done') {
          setFeedback({ kind: 'ok', message: t('已保存并切换至新的 Bun 运行环境') })
        } else if (settled.state === 'timeout') {
          setFeedback({ kind: 'info', message: t('结果尚未确认，请刷新插件状态后再操作') })
        } else {
          setFeedback({ kind: 'err', message: t('结果尚未确认，请刷新插件状态后再操作') })
        }
      } else {
        store.toast(t('Bun 运行环境已保存'), 'success')
        setFeedback({ kind: 'ok', message: t('Bun 运行环境已保存并生效') })
      }
      const fresh = await fetchBunRuntime().catch(() => null)
      if (fresh) applyRuntime(fresh)
    } catch (cause) {
      setFeedback({ kind: 'err', message: errorText(cause, t('保存失败')) })
    } finally {
      setSaving(false)
    }
  }

  const modeOptions: ReadonlyArray<{ id: ScriptBunMode; label: string }> = [
    { id: 'managed', label: t('软件托管') },
    { id: 'system', label: t('系统已安装') },
    { id: 'custom', label: t('手动指定路径') },
  ]
  const envActive = runtime?.effectiveSource === 'env'
  const minVersion = runtime?.minVersion || '1.2.0'
  const managedVersion = runtime?.managedVersion || runtime?.version || '1.4.2'
  /** iOS 本机内嵌网关：脚本宿主由 App 内置 QuickJS 执行（A2A-BUN-IOS-FIX），没有 Bun 可配。 */
  const embeddedEngine = isEmbeddedScriptEngine(runtime)

  return (
    <BottomSheet
      open
      title={t(embeddedEngine ? '脚本插件运行引擎' : 'Bun 运行环境')}
      onClose={onClose}
      footer={<SheetCloseFooter onClose={onClose} />}
    >
      {status === 'loading' ? (
        <EmptyBlock icon='terminal' title={t('读取中…')} />
      ) : status === 'locked' ? (
        <SheetLocked onLogin={() => store.openAuth()} />
      ) : status === 'unsupported' ? (
        <CommonCard>
          <div style={{ fontSize: 13, color: 'var(--fc-text-secondary)', lineHeight: 1.55 }}>
            {t('当前连接的服务端版本暂不支持自定义 Bun 运行环境，请升级服务端后再配置。')}
          </div>
        </CommonCard>
      ) : status === 'error' || !runtime ? (
        <LoadError message={error || t('读取 Bun 运行环境失败')} onRetry={() => load()} />
      ) : embeddedEngine ? (
        <CommonCard>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
            <TonalChip tone='success'>{formatBunRuntimeBadge(runtime, t)}</TonalChip>
          </div>
          <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)', lineHeight: 1.55 }}>
            {t('本机内嵌网关使用 App 内置的脚本引擎（QuickJS）直接运行 Magpie 脚本插件，不需要下载或配置 Bun 运行时；插件商城里的 Magpie 插件可直接安装使用。')}
          </div>
        </CommonCard>
      ) : (
        <>
          <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)', lineHeight: 1.55, padding: '0 4px' }}>
            {t('仅用于运行第三方兼容脚本插件（OpenCode / Pi / Magpie）。本机或环境变量指定时要求 Bun {min} 及以上版本。', { min: minVersion })}
          </div>

          <CommonCard>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
              <TonalChip tone={runtime.installed ? 'success' : 'warning'}>
                {formatBunRuntimeBadge(runtime, t)}
              </TonalChip>
              <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>
                {t('当前生效：{source}', { source: bunSourceLabel(runtime.effectiveSource, t) })}
              </span>
            </div>

            {envActive ? (
              <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', lineHeight: 1.5 }}>
                <div>
                  {t('当前由服务端环境变量 {env} 指定，优先级高于界面配置。如需改用界面设置，请移除该环境变量并重启服务。', {
                    env: runtime.envVar || 'AGENT2API_BUN_PATH',
                  })}
                </div>
                {runtime.envPath ? (
                  <code style={{ display: 'block', wordBreak: 'break-all', fontSize: 11.5 }}>{runtime.envPath}</code>
                ) : null}
              </div>
            ) : null}

            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>{t('运行方式')}</span>
              <SegmentedControl
                inCard
                options={modeOptions}
                value={mode}
                onChange={next => {
                  if (busy || !editable) return
                  setMode(next)
                  setFeedback(null)
                }}
              />
            </div>

            {mode === 'managed' ? (
              <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', lineHeight: 1.5 }}>
                <div style={{ color: 'var(--fc-text)' }}>
                  {runtime.managedInstalled
                    ? t('托管版 Bun {version} 已下载就绪。', { version: managedVersion })
                    : t('托管版 Bun {version} 尚未下载，将在安装或启用脚本插件时按需自动下载并校验。', { version: managedVersion })}
                </div>
                {runtime.managedPath ? (
                  <code style={{ display: 'block', wordBreak: 'break-all', fontSize: 11.5 }}>{runtime.managedPath}</code>
                ) : null}
              </div>
            ) : null}

            {mode === 'system' ? (
              <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', lineHeight: 1.5 }}>
                {runtime.detectedSystemPath ? (
                  <>
                    <div style={{ color: 'var(--fc-text)' }}>{t('已检测到系统安装的 Bun：')}</div>
                    <code style={{ display: 'block', wordBreak: 'break-all', fontSize: 11.5 }}>{runtime.detectedSystemPath}</code>
                  </>
                ) : (
                  <div>{t('未在系统 PATH 或常见安装目录中找到本机 Bun，可改用「手动指定路径」或「软件托管」。')}</div>
                )}
              </div>
            ) : null}

            {mode === 'custom' ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>
                  {t('Bun 可执行文件路径')}
                </span>
                <input
                  className='fc-input'
                  style={{ fontFamily: 'var(--fc-font-mono, monospace)', fontSize: 13 }}
                  disabled={busy || !editable}
                  autoComplete='off'
                  autoCapitalize='off'
                  spellCheck={false}
                  value={customPath}
                  placeholder={t('例如 C:\\Users\\...\\bun.exe 或 /usr/local/bin/bun')}
                  onChange={event => {
                    setCustomPath(event.target.value)
                    setFeedback(null)
                  }}
                />
                <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', lineHeight: 1.5 }}>
                  {t('请填写网关所在机器上的 Bun 绝对路径；软件仅校验启动与版本号，请确保指定文件来源可信。')}
                </div>
              </div>
            ) : null}

            {runtime.activeRunning && runtime.activePath ? (
              <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', wordBreak: 'break-all' }}>
                {t('当前脚本宿主运行中：')}
                <code style={{ marginLeft: 4, fontSize: 11.5 }}>{runtime.activePath}</code>
              </div>
            ) : null}

            {!editable ? <ReadOnlyNote /> : null}

            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
              <button
                type='button'
                className='fc-btn is-tonal is-sm is-pill'
                disabled={busy || !editable}
                onClick={() => void handleTest()}
              >
                {testing ? t('检测中…') : t('检测可用性')}
              </button>
              <button
                type='button'
                className='fc-btn is-primary is-sm is-pill'
                disabled={busy || !editable || !saveEnabled}
                onClick={() => void handleSave()}
              >
                {saving ? t('保存中…') : t('保存并应用')}
              </button>
            </div>

            {feedback ? (
              <div
                style={{
                  fontSize: 12.5,
                  lineHeight: 1.5,
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-word',
                  color:
                    feedback.kind === 'err'
                      ? 'var(--fc-danger)'
                      : feedback.kind === 'ok'
                        ? 'var(--fc-success, var(--fc-text))'
                        : 'var(--fc-text-secondary)',
                }}
              >
                {feedback.message}
              </div>
            ) : null}

            {!feedback && runtime.error ? (
              <div style={{ fontSize: 12.5, lineHeight: 1.5, whiteSpace: 'pre-wrap', wordBreak: 'break-word', color: 'var(--fc-danger)' }}>
                {runtime.error}
              </div>
            ) : null}
          </CommonCard>
          {dirty ? <div className="fc-plugin-note">{t('修改尚未保存')}</div> : null}
        </>
      )}
    </BottomSheet>
  )
}
