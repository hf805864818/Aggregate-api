import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import {
  downloadCloudSync,
  fetchCloudSync,
  fetchCloudSyncRemote,
  importCloudSyncKey,
  saveCloudSync,
  testCloudSync,
  uploadCloudSync,
} from '../core/api-data'
import { ApiError } from '../core/client'
import {
  AUTO_SYNC_INTERVAL_PRESETS,
  PROVIDER_S3,
  PROVIDER_WEBDAV,
  S3_PRESETS,
  S3_URL_STYLE_AUTO,
  S3_URL_STYLE_OPTIONS,
  WEBDAV_PRESETS,
  cloudSyncFormFromView,
  detectS3PresetId,
  emptyCloudSyncForm,
  formatCloudInterval,
  parseCloudSyncInterval,
  type CloudSyncForm,
  type CloudSyncRemote,
  type CloudSyncView,
} from '../core/data-settings'
import { formatDateTime } from '../core/format'
import { t } from '../core/i18n'
import { apiBase } from '../core/servers'
import { pushBackHandler, store } from '../core/store'
import { InsecureHttpNotice } from '../ui/security-notice'
import {
  BottomSheet,
  CommonCard,
  CommonSwitch,
  SectionHeader,
  SegmentedControl,
  TonalChip,
} from '../ui/components'
import { PickerSheet, PickerTrigger } from '../ui/pickers'

/**
 * 手机端「设置 → 数据 → 云同步」（G-22）。
 *
 * 与桌面 `settings-cloud-sync.tsx` 同一套端点与语义（全是 HTTP API，已核实
 * `http.rs:691-702`）：GET/PUT /api/cloud-sync、POST /api/cloud-sync/test、
 * GET /api/cloud-sync/remote、POST /api/cloud-sync/{upload,download,import-key}。
 *
 * 版式：状态视图 + 整份表单，操作与原桌面一致：
 *   保存（整份表单，密码留空 = 沿用，保存后自动测一次连接）
 *   测试连接 / 上传到云端（先读远端摘要确认覆盖）/ 从云端恢复（先读远端摘要；
 *   密钥指纹不一致先输同步密码导入密钥再确认整体替换）。
 */

type Busy = 'load' | 'test' | 'save' | 'upload' | 'download' | 'remote' | 'key' | null
type DialogKind = 'upload' | 'download' | 'key' | null
type PickerKind = 'webdav' | 's3' | 'interval' | 'urlStyle' | null

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function formatRemoteDate(raw?: string): string {
  if (!raw) return '—'
  const parsed = new Date(raw)
  return Number.isNaN(parsed.getTime()) ? raw : parsed.toLocaleString()
}

function detectWebdavPresetId(baseUrl: string): string {
  if (!baseUrl) return 'custom'
  try {
    const host = new URL(baseUrl).host
    const matched = WEBDAV_PRESETS.find(preset => {
      if (!preset.baseUrl) return false
      try {
        return new URL(preset.baseUrl).host === host
      } catch {
        return false
      }
    })
    return matched?.id || 'custom'
  } catch {
    return 'custom'
  }
}

function Field({
  label,
  hint,
  children,
}: {
  label: ReactNode
  hint?: ReactNode
  children: ReactNode
}) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--fc-text-secondary)' }}>
        {label}
      </span>
      {children}
      {hint ? (
        <span style={{ fontSize: 11.5, lineHeight: 1.55, color: 'var(--fc-text-tertiary)' }}>
          {hint}
        </span>
      ) : null}
    </div>
  )
}

function SettingRow({
  title,
  hint,
  control,
}: {
  title: ReactNode
  hint?: ReactNode
  control: ReactNode
}) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
      <div style={{ minWidth: 0, flex: 1 }}>
        <div style={{ fontSize: 13.5, fontWeight: 600 }}>{title}</div>
        {hint ? (
          <div style={{ fontSize: 11.5, lineHeight: 1.5, color: 'var(--fc-text-tertiary)', marginTop: 2 }}>
            {hint}
          </div>
        ) : null}
      </div>
      {control}
    </div>
  )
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

export function CloudSyncSheet({ onBack }: { onBack: () => void }) {
  const [view, setView] = useState<CloudSyncView | null>(null)
  const [form, setForm] = useState<CloudSyncForm>(emptyCloudSyncForm)
  const [dirty, setDirty] = useState(false)
  const [busy, setBusy] = useState<Busy>('load')
  const [loadError, setLoadError] = useState('')
  const [remote, setRemote] = useState<CloudSyncRemote | null>(null)
  const [dialog, setDialog] = useState<DialogKind>(null)
  const [keyPassword, setKeyPassword] = useState('')
  const [picker, setPicker] = useState<PickerKind>(null)
  const [s3PresetOverride, setS3PresetOverride] = useState<string | null>(null)

  const alive = useRef(true)
  const busyRef = useRef<Busy>(busy)
  const dirtyRef = useRef(dirty)
  const dialogRef = useRef<DialogKind>(dialog)
  const pickerRef = useRef<PickerKind>(picker)
  busyRef.current = busy
  dirtyRef.current = dirty
  dialogRef.current = dialog
  pickerRef.current = picker

  const toastError = (message: string) => store.toast(message, 'danger')

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  const pullView = useCallback(async (silent = false): Promise<void> => {
    try {
      const data = await fetchCloudSync()
      if (!alive.current) return
      if (!data || !data.webdav || !data.s3) throw new Error(t('配置响应不完整'))
      setView(data)
      setForm(cloudSyncFormFromView(data))
      setDirty(false)
      setLoadError('')
    } catch (error) {
      if (!alive.current) return
      setLoadError(messageOf(error))
      if (!silent) toastError(t('读取云同步设置失败：{message}', { message: messageOf(error) }))
    }
  }, [])

  useEffect(() => {
    void (async () => {
      setBusy('load')
      await pullView(true)
      if (alive.current) setBusy(null)
    })()
  }, [pullView])

  useEffect(() => {
    return pushBackHandler(() => {
      if (busyRef.current !== null) return
      if (pickerRef.current) {
        setPicker(null)
        return
      }
      if (dialogRef.current) {
        setDialog(null)
        return
      }
      onBack()
    })
  }, [onBack])

  const patch = (changes: Partial<CloudSyncForm>) => {
    setForm(current => ({ ...current, ...changes }))
    setDirty(true)
  }

  const disabled = busy !== null
  const isWebDav = form.provider !== PROVIDER_S3
  const webdavPreset =
    WEBDAV_PRESETS.find(item => item.id === detectWebdavPresetId(form.webdavBaseUrl)) ||
    WEBDAV_PRESETS[WEBDAV_PRESETS.length - 1]
  const detectedS3PresetId = s3PresetOverride ?? detectS3PresetId(form.s3Endpoint, form.s3Region)
  const s3Preset = S3_PRESETS.find(item => item.id === detectedS3PresetId) ?? S3_PRESETS[0]
  const s3UrlStyleOption =
    S3_URL_STYLE_OPTIONS.find(item => item.id === (form.s3UrlStyle || S3_URL_STYLE_AUTO)) ||
    S3_URL_STYLE_OPTIONS[0]
  const intervalOptions = [...new Set([...AUTO_SYNC_INTERVAL_PRESETS, form.autoSyncIntervalMinutes])]
    .sort((a, b) => a - b)
    .map(minutes => ({ value: String(minutes), label: formatCloudInterval(minutes) }))

  const validateInterval = (): boolean => {
    const parsed = parseCloudSyncInterval(form.autoSyncIntervalMinutes)
    if (!parsed.ok) {
      store.toast(parsed.message, 'danger')
      return false
    }
    if (parsed.value !== form.autoSyncIntervalMinutes) {
      patch({ autoSyncIntervalMinutes: parsed.value })
    }
    return true
  }

  const test = async (payloadForm: CloudSyncForm = form) => {
    setBusy('test')
    try {
      const result = await testCloudSync(payloadForm)
      if (alive.current) {
        store.toast(t('✅ 连接成功：{path}', { path: result?.remotePath || '' }), 'success')
      }
    } catch (error) {
      if (alive.current) toastError(t('连接失败：{message}', { message: messageOf(error) }))
    } finally {
      if (alive.current) setBusy(null)
    }
  }

  const save = async () => {
    if (disabled) return
    if (!validateInterval()) return
    const payloadForm = form
    setBusy('save')
    try {
      const data = await saveCloudSync(payloadForm)
      if (alive.current) {
        if (data && data.webdav && data.s3) {
          setView(data)
          setForm(cloudSyncFormFromView(data))
        } else {
          await pullView(true)
        }
        setDirty(false)
        store.toast(t('✅ 云同步设置已保存'), 'success')
      }
    } catch (error) {
      if (alive.current) {
        toastError(t('保存失败：{message}', { message: messageOf(error) }))
        setBusy(null)
      }
      return
    }
    if (!alive.current) return
    setBusy(null)
    // 保存后自动测一次连接（与桌面 / cc-switch 同款：保存成功 ≠ 凭据可用）
    await test(payloadForm)
  }

  const fetchRemote = async (): Promise<CloudSyncRemote | null> => {
    setBusy('remote')
    try {
      return await fetchCloudSyncRemote()
    } catch (error) {
      if (alive.current) toastError(t('读取远端信息失败：{message}', { message: messageOf(error) }))
      return null
    } finally {
      if (alive.current) setBusy(null)
    }
  }

  const beginUpload = async () => {
    if (busyRef.current) return
    if (dirtyRef.current) {
      store.toast(t('请先保存设置再同步'), 'danger')
      return
    }
    const info = await fetchRemote()
    if (!alive.current || !info) return
    setRemote(info.empty ? null : info)
    setDialog('upload')
  }

  const confirmUpload = async () => {
    setDialog(null)
    setBusy('upload')
    try {
      const result = await uploadCloudSync()
      if (!alive.current) return
      store.toast(
        t('✅ 已上传到云端（{size}）', {
          size: `${Math.round((Number(result?.bytes) || 0) / 1024)} KB`,
        }),
        'success',
      )
      await pullView(true)
    } catch (error) {
      if (alive.current) toastError(t('上传失败：{message}', { message: messageOf(error) }))
    } finally {
      if (alive.current) setBusy(null)
    }
  }

  const beginDownload = async () => {
    if (busyRef.current) return
    if (dirtyRef.current) {
      store.toast(t('请先保存设置再同步'), 'danger')
      return
    }
    const info = await fetchRemote()
    if (!alive.current || !info) return
    if (info.empty) {
      store.toast(t('远端还没有可下载的同步数据'))
      return
    }
    if (info.compatible === false) {
      toastError(info.incompatibleReason || t('远端数据与当前版本不兼容'))
      return
    }
    setRemote(info)
    if (info.keyRequired) {
      if (info.hasKeyArtifact === false) {
        toastError(
          t('远端快照使用了另一把账号密钥，但没有携带密钥文件，无法在本机解密。请在原来那台机器上重新上传一次。'),
        )
        return
      }
      setKeyPassword('')
      setDialog('key')
      return
    }
    setDialog('download')
  }

  const confirmDownload = async () => {
    setDialog(null)
    setBusy('download')
    try {
      const result = await downloadCloudSync()
      if (!alive.current) return
      const note = result?.safetyBackup
        ? t('，替换前的数据已备份为 {name}', { name: result.safetyBackup })
        : ''
      store.toast(t('✅ 已从云端恢复{note}', { note }), 'success')
      await pullView(true)
      void store.refresh(true)
    } catch (error) {
      if (!alive.current) return
      if (error instanceof ApiError && error.status === 409) {
        // 远端密钥与本机不一致：转入「输入同步密码导入密钥」流程
        setKeyPassword('')
        setDialog('key')
        store.toast(t('远端快照使用了另一把账号密钥，请先输入同步密码导入密钥'))
      } else {
        toastError(t('下载失败：{message}', { message: messageOf(error) }))
      }
    } finally {
      if (alive.current) setBusy(null)
    }
  }

  const importKey = async () => {
    if (!keyPassword) {
      store.toast(t('请输入同步密码'), 'danger')
      return
    }
    setBusy('key')
    try {
      await importCloudSyncKey(keyPassword)
      if (!alive.current) return
      setKeyPassword('')
      store.toast(t('✅ 已导入账号密钥，请继续下载'), 'success')
      setDialog(null)
      try {
        const info = await fetchCloudSyncRemote()
        if (!alive.current) return
        if (info && !info.empty) {
          if (info.keyRequired) {
            toastError(t('导入的账号密钥与远端记录不一致，请确认同步密码是否正确'))
          } else {
            setRemote(info)
            setDialog('download')
          }
        }
      } catch (error) {
        toastError(t('读取远端信息失败：{message}', { message: messageOf(error) }))
      }
    } catch (error) {
      if (alive.current) toastError(t('导入密钥失败：{message}', { message: messageOf(error) }))
    } finally {
      if (alive.current) setBusy(null)
    }
  }

  const status = view?.status || {}
  const showAutoError = Boolean(status.lastError) && status.lastErrorSource === 'auto'
  const lastSync = formatDateTime(status.lastSyncAt)
  const statusLabel = !view
    ? busy === 'load'
      ? t('正在加载…')
      : loadError
        ? t('不可用')
        : t('未启用')
    : view.enabled
      ? t('已启用')
      : t('未启用')

  return (
    <>
      <BottomSheet
        open
        title={
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <span>{t('云同步')}</span>
            <TonalChip tone={loadError ? 'danger' : view?.enabled ? 'success' : 'neutral'}>
              {statusLabel}
            </TonalChip>
          </span>
        }
        onClose={() => {
          if (!busyRef.current) onBack()
        }}
        actions={
          <>
            <button
              type='button'
              className='fc-btn is-sm is-pill'
              disabled={disabled}
              onClick={() => onBack()}
            >
              {t('返回')}
            </button>
            <button
              type='button'
              className='fc-btn is-sm is-pill'
              disabled={disabled}
              onClick={() => {
                void (async () => {
                  setBusy('load')
                  await pullView()
                  if (alive.current) setBusy(null)
                })()
              }}
            >
              {t('刷新')}
            </button>
          </>
        }
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, paddingBottom: 8 }}>
          {loadError && !view ? (
            <CommonCard>
              <div style={{ fontSize: 12.5, color: 'var(--fc-danger)', whiteSpace: 'pre-wrap' }}>
                {t('未能读取云同步设置，请稍后重试。')}
                {'\n'}
                {loadError}
              </div>
            </CommonCard>
          ) : null}

          {!view && !loadError ? (
            <CommonCard>
              <div style={{ fontSize: 13, color: 'var(--fc-text-secondary)' }}>
                {busy === 'load' ? t('正在加载…') : t('未能读取云同步设置，请稍后重试。')}
              </div>
            </CommonCard>
          ) : null}

          {view ? (
            <CommonCard>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ fontSize: 13.5, fontWeight: 700 }}>{t('同步状态')}</div>
                <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)', lineHeight: 1.6 }}>
                  {lastSync !== '—'
                    ? t('上次同步：{time}（{action}）', {
                        time: lastSync,
                        action: status.lastAction === 'download' ? t('下载') : t('上传'),
                      })
                    : t('还没有同步过。')}
                </div>
                <div style={{ fontSize: 12, color: 'var(--fc-text-tertiary)', wordBreak: 'break-all' }}>
                  {view.remotePath ? t('远端路径：{path}', { path: view.remotePath }) : ''}
                </div>
                <div style={{ fontSize: 12, color: 'var(--fc-text-tertiary)' }}>
                  {t('服务商')}：{view.provider === PROVIDER_S3 ? t('S3 兼容存储') : 'WebDAV'}
                  {' · '}
                  {view.autoSync
                    ? t('自动同步已开启') : t('仅用本地数据')}
                  {view.autoSync
                    ? `（${formatCloudInterval(view.autoSyncIntervalMinutes)}）`
                    : ''}
                  {' · '}
                  {view.hasSyncPassword ? t('已设置同步密码') : t('未设置同步密码')}
                </div>
                {status.lastError ? (
                  <div
                    style={{
                      background: 'var(--fc-danger-soft)',
                      color: 'var(--fc-danger)',
                      borderRadius: 10,
                      padding: '8px 10px',
                      fontSize: 12,
                      lineHeight: 1.55,
                      whiteSpace: 'pre-wrap',
                    }}
                  >
                    <strong>
                      {showAutoError ? t('自动同步上次失败') : t('上次同步失败')}
                    </strong>
                    {'\n'}
                    {status.lastError}
                    {showAutoError ? (
                      <div style={{ marginTop: 4 }}>
                        {t('改动仍保存在本机，系统会延长等待并自动重试；修复网络或凭据后，也可以手动点「上传到云端」。')}
                        {status.retryAt ? (
                          <div>
                            {t('下次自动重试：{time}', { time: formatDateTime(status.retryAt) })}
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </CommonCard>
          ) : null}

          {view ? (
            <>
              <SectionHeader title={t('云同步设置')} />
              <CommonCard>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  <Field label={t('服务商')}>
                    <SegmentedControl
                      options={[
                        { id: PROVIDER_WEBDAV, label: 'WebDAV' },
                        { id: PROVIDER_S3, label: t('S3 兼容存储') },
                      ]}
                      value={form.provider === PROVIDER_S3 ? PROVIDER_S3 : PROVIDER_WEBDAV}
                      onChange={value => patch({ provider: value })}
                    />
                  </Field>

                  {isWebDav ? (
                    <>
                      <Field label={t('预设')}>
                        <PickerTrigger
                          valueLabel={webdavPreset.label}
                          onClick={() => setPicker('webdav')}
                          ariaLabel={t('预设')}
                        />
                      </Field>
                      <Field label={t('服务器地址')}>
                        <input
                          className='fc-input'
                          value={form.webdavBaseUrl}
                          disabled={disabled}
                          placeholder='https://dav.example.com/dav/'
                          autoComplete='off'
                          onChange={event => patch({ webdavBaseUrl: event.target.value })}
                        />
                      </Field>
                      <Field label={t('用户名')}>
                        <input
                          className='fc-input'
                          value={form.webdavUsername}
                          disabled={disabled}
                          autoComplete='off'
                          onChange={event => patch({ webdavUsername: event.target.value })}
                        />
                      </Field>
                      <Field label={t('密码')}>
                        <InsecureHttpNotice base={apiBase()} />
                        <input
                          className='fc-input'
                          type='password'
                          value={form.webdavPassword}
                          disabled={disabled}
                          autoComplete='off'
                          placeholder={
                            view.webdav.hasPassword
                              ? t('已保存，留空沿用')
                              : t('第三方应用密码')
                          }
                          onChange={event => patch({ webdavPassword: event.target.value })}
                        />
                      </Field>
                      <Field
                        label={t('自定义 User-Agent')}
                        hint={t(
                          '可选。部分服务（如中国科技云数据胶囊）会按 User-Agent 校验凭据绑定的客户端类型，此时填写包含该类型名的字符串（例如 rclone/v1.67.0）。留空则维持默认。',
                        )}
                      >
                        <input
                          className='fc-input'
                          value={form.webdavUserAgent}
                          disabled={disabled}
                          autoComplete='off'
                          placeholder={t('留空使用默认')}
                          onChange={event => patch({ webdavUserAgent: event.target.value })}
                        />
                        {webdavPreset.hint ? (
                          <span style={{ fontSize: 11.5, lineHeight: 1.55, color: 'var(--fc-text-tertiary)' }}>
                            {webdavPreset.hint}
                          </span>
                        ) : null}
                      </Field>
                    </>
                  ) : (
                    <>
                      <Field label={t('预设')}>
                        <PickerTrigger
                          valueLabel={s3Preset.label}
                          onClick={() => setPicker('s3')}
                          ariaLabel={t('预设')}
                        />
                      </Field>
                      <Field label={t('区域（Region）')}>
                        <input
                          className='fc-input'
                          value={form.s3Region}
                          disabled={disabled}
                          placeholder={s3Preset.regionPlaceholder}
                          autoComplete='off'
                          onChange={event => patch({ s3Region: event.target.value })}
                        />
                      </Field>
                      <Field label={t('存储桶（Bucket）')}>
                        <input
                          className='fc-input'
                          value={form.s3Bucket}
                          disabled={disabled}
                          autoComplete='off'
                          onChange={event => patch({ s3Bucket: event.target.value })}
                        />
                      </Field>
                      <Field label={t('Access Key ID')}>
                        <input
                          className='fc-input'
                          value={form.s3AccessKeyId}
                          disabled={disabled}
                          autoComplete='off'
                          onChange={event => patch({ s3AccessKeyId: event.target.value })}
                        />
                      </Field>
                      <Field label={t('Secret Access Key')}>
                        <InsecureHttpNotice base={apiBase()} />
                        <input
                          className='fc-input'
                          type='password'
                          value={form.s3SecretAccessKey}
                          disabled={disabled}
                          autoComplete='off'
                          placeholder={view.s3.hasSecretKey ? t('已保存，留空沿用') : ''}
                          onChange={event => patch({ s3SecretAccessKey: event.target.value })}
                        />
                      </Field>
                      <Field label={t('Endpoint')}>
                        <input
                          className='fc-input'
                          value={form.s3Endpoint}
                          disabled={disabled}
                          autoComplete='off'
                          placeholder={t('留空使用 AWS 官方地址')}
                          onChange={event => {
                            setS3PresetOverride(null)
                            patch({ s3Endpoint: event.target.value })
                          }}
                        />
                      </Field>
                      <Field label={t('地址风格')}>
                        <PickerTrigger
                          valueLabel={s3UrlStyleOption.label}
                          onClick={() => setPicker('urlStyle')}
                          ariaLabel={t('地址风格')}
                        />
                      </Field>
                      <Field
                        label={t('自定义 User-Agent')}
                        hint={t(
                          '可选。部分服务（如中国科技云数据胶囊）会按 User-Agent 校验凭据绑定的客户端类型，此时填写包含该类型名的字符串（例如 rclone/v1.67.0）。留空则维持默认。',
                        )}
                      >
                        <input
                          className='fc-input'
                          value={form.s3UserAgent}
                          disabled={disabled}
                          autoComplete='off'
                          placeholder={t('留空使用默认')}
                          onChange={event => patch({ s3UserAgent: event.target.value })}
                        />
                      </Field>
                      {s3Preset.hint ? (
                        <span style={{ fontSize: 11.5, lineHeight: 1.55, color: 'var(--fc-text-tertiary)' }}>
                          {s3Preset.hint}
                        </span>
                      ) : null}
                    </>
                  )}

                  <Field label={t('远程根目录')}>
                    <input
                      className='fc-input'
                      value={form.remoteRoot}
                      disabled={disabled}
                      placeholder='agent2api-sync'
                      autoComplete='off'
                      onChange={event => patch({ remoteRoot: event.target.value })}
                    />
                  </Field>
                  <Field label={t('档案')}>
                    <input
                      className='fc-input'
                      value={form.profile}
                      disabled={disabled}
                      placeholder='default'
                      autoComplete='off'
                      onChange={event => patch({ profile: event.target.value })}
                    />
                  </Field>
                  <Field
                    label={t('同步密码')}
                    hint={t(
                      '用于加密上云的账号密钥。请自己记牢 —— 它不保存到云端，换机下载时必须输入同一个密码，否则账号数据无法解密。',
                    )}
                  >
                    <InsecureHttpNotice base={apiBase()} />
                    <input
                      className='fc-input'
                      type='password'
                      value={form.syncPassword}
                      disabled={disabled}
                      autoComplete='new-password'
                      placeholder={
                        view.hasSyncPassword
                          ? t('已保存，留空沿用')
                          : t('至少 8 位，换机下载时需要')
                      }
                      onChange={event => patch({ syncPassword: event.target.value })}
                    />
                  </Field>

                  <SettingRow
                    title={t('启用云同步')}
                    hint={t('关闭后手动上传 / 下载也会被拒绝。')}
                    control={
                      <CommonSwitch
                        checked={form.enabled}
                        disabled={disabled}
                        onChange={checked =>
                          patch({ enabled: checked, autoSync: checked ? form.autoSync : false })
                        }
                      />
                    }
                  />
                  <SettingRow
                    title={t('自动同步')}
                    hint={t(
                      '仅在账号、配置、签到或余额等实质内容变化时上传；导出时间或查询时间单独变化不会触发上传。',
                    )}
                    control={
                      <CommonSwitch
                        checked={form.autoSync}
                        disabled={disabled || !form.enabled}
                        onChange={checked => patch({ autoSync: checked })}
                      />
                    }
                  />
                  <Field
                    label={t('最小自动上传间隔')}
                    hint={t(
                      '默认 5 分钟。间隔内的变化合并为最新快照，到期后上传；手动上传不受限制。失败后会延长等待并自动重试。',
                    )}
                  >
                    <PickerTrigger
                      valueLabel={formatCloudInterval(form.autoSyncIntervalMinutes)}
                      disabled={disabled || !form.autoSync || !form.enabled}
                      onClick={() => setPicker('interval')}
                      ariaLabel={t('最小自动上传间隔')}
                    />
                  </Field>
                </div>
              </CommonCard>

              {dirty ? (
                <div style={{ fontSize: 12, color: 'var(--fc-warning)', padding: '0 4px' }}>
                  {t('有未保存的改动：保存后才能同步（测试连接不受影响）。')}
                </div>
              ) : null}

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                <button
                  type='button'
                  className='fc-btn is-tonal is-sm is-pill'
                  disabled={disabled}
                  onClick={() => void test()}
                >
                  {busy === 'test' ? t('测试中…') : t('测试连接')}
                </button>
                <button
                  type='button'
                  className='fc-btn is-primary is-sm is-pill'
                  disabled={disabled || !dirty}
                  onClick={() => void save()}
                >
                  {busy === 'save' ? t('保存中…') : t('保存')}
                </button>
                <button
                  type='button'
                  className='fc-btn is-primary is-sm is-pill'
                  disabled={disabled || dirty || !view.enabled}
                  onClick={() => void beginUpload()}
                >
                  {busy === 'upload'
                    ? t('上传中…')
                    : busy === 'remote'
                      ? t('读取远端…')
                      : t('上传到云端')}
                </button>
                <button
                  type='button'
                  className='fc-btn is-danger is-sm is-pill'
                  disabled={disabled || dirty || !view.enabled}
                  onClick={() => void beginDownload()}
                >
                  {busy === 'download' ? t('下载中…') : t('从云端恢复')}
                </button>
              </div>

              <DangerNote title={t('上传内容含加密后的账号凭证与网关配置')}>
                {t(
                  '，以及代理池 / 订阅里可能存在的代理凭据。请使用只有你能访问的私有存储；账号密钥由同步密码单独加密，泄露存储本身不等于泄露账号。',
                )}
              </DangerNote>
            </>
          ) : null}
        </div>
      </BottomSheet>

      {/* 上传确认 */}
      <BottomSheet
        open={dialog === 'upload'}
        title={t('上传到云端')}
        onClose={() => setDialog(null)}
        footer={
          <div style={{ display: 'flex', gap: 10 }}>
            <button type='button' className='fc-btn' style={{ flex: 'none' }} onClick={() => setDialog(null)}>
              {t('取消')}
            </button>
            <button
              type='button'
              className='fc-btn is-primary'
              style={{ flex: 1 }}
              onClick={() => void confirmUpload()}
            >
              {t('确认上传')}
            </button>
          </div>
        }
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, fontSize: 13, lineHeight: 1.65 }}>
          <div>
            {t('本机的业务数据（账号、配置、Agent 配置、代理池 / 订阅、签到与余额记录）将上传并')}
            <strong>{t('覆盖')}</strong>
            {t('远端同一路径下的旧快照。事件日志、请求明细与调试报文不会上传。')}
          </div>
          <div style={{ fontSize: 12, color: 'var(--fc-text-tertiary)', wordBreak: 'break-all' }}>
            {t('目标路径：{path}', { path: view?.remotePath || '' })}
          </div>
          {remote ? (
            <DangerNote title={t('远端已有一份快照，将被覆盖')}>
              {t('来自 {device}，生成于 {time}', {
                device: remote.deviceName || t('未知设备'),
                time: formatRemoteDate(remote.createdAt),
              })}
            </DangerNote>
          ) : (
            <div style={{ fontSize: 12, color: 'var(--fc-text-tertiary)' }}>
              {t('远端该路径下还没有快照，本次是首次上传。')}
            </div>
          )}
        </div>
      </BottomSheet>

      {/* 下载确认 */}
      <BottomSheet
        open={dialog === 'download'}
        title={t('从云端恢复')}
        onClose={() => setDialog(null)}
        footer={
          <div style={{ display: 'flex', gap: 10 }}>
            <button type='button' className='fc-btn' style={{ flex: 'none' }} onClick={() => setDialog(null)}>
              {t('取消')}
            </button>
            <button
              type='button'
              className='fc-btn is-danger'
              style={{ flex: 1 }}
              onClick={() => void confirmDownload()}
            >
              {t('替换并恢复')}
            </button>
          </div>
        }
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, fontSize: 13, lineHeight: 1.65 }}>
          <DangerNote>
            {t('本机的账号、网关配置、Agent 配置、代理池 / 订阅、签到与余额记录将被远端快照')}
            <strong>{t('整体替换')}</strong>
            {t('。事件日志、请求明细、调试报文与面板登录态保持不变。替换前会自动把当前业务数据备份到配置目录的 backups/ 下。')}
          </DangerNote>
          <div style={{ fontSize: 12.5, display: 'flex', flexDirection: 'column', gap: 3 }}>
            <div>{t('来源设备：{device}', { device: remote?.deviceName || t('未知设备') })}</div>
            <div>{t('生成时间：{time}', { time: formatRemoteDate(remote?.createdAt) })}</div>
            <div>{t('应用版本：{version}', { version: remote?.appVersion || '—' })}</div>
            <div>{t('包含：{items}', { items: (remote?.artifacts || []).join(', ') || '—' })}</div>
          </div>
        </div>
      </BottomSheet>

      {/* 同步密码（远端密钥与本机不一致时） */}
      <BottomSheet
        open={dialog === 'key'}
        title={t('输入同步密码')}
        onClose={() => setDialog(null)}
        footer={
          <div style={{ display: 'flex', gap: 10 }}>
            <button type='button' className='fc-btn' style={{ flex: 'none' }} onClick={() => setDialog(null)}>
              {t('取消')}
            </button>
            <button
              type='button'
              className='fc-btn is-primary'
              style={{ flex: 1 }}
              disabled={busy === 'key'}
              onClick={() => void importKey()}
            >
              {busy === 'key' ? t('导入中…') : t('导入密钥并继续')}
            </button>
          </div>
        }
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, fontSize: 13, lineHeight: 1.65 }}>
          <div>
            {t(
              '远端快照使用的账号密钥与本机不同。请输入上传那台机器设置的同步密码，用它解出密钥装到本机后再继续下载。',
            )}
          </div>
          <div style={{ fontSize: 12, color: 'var(--fc-text-tertiary)' }}>
            {t('导入前会把本机的 account.key 改名备份（account.key.bak-时间戳），不会直接删除。')}
          </div>
          <Field label={t('同步密码')}>
            <InsecureHttpNotice base={apiBase()} />
            <input
              className='fc-input'
              type='password'
              value={keyPassword}
              autoComplete='off'
              onChange={event => setKeyPassword(event.target.value)}
              onKeyDown={event => {
                if (event.key === 'Enter') void importKey()
              }}
            />
          </Field>
        </div>
      </BottomSheet>

      <PickerSheet
        open={picker === 'webdav'}
        title={t('预设')}
        value={webdavPreset.id}
        options={WEBDAV_PRESETS.map(item => ({ value: item.id, label: item.label }))}
        onSelect={value => {
          const preset = WEBDAV_PRESETS.find(item => item.id === value)
          if (preset?.baseUrl) patch({ webdavBaseUrl: preset.baseUrl })
          setPicker(null)
        }}
        onClose={() => setPicker(null)}
      />
      <PickerSheet
        open={picker === 's3'}
        title={t('预设')}
        value={s3Preset.id}
        options={S3_PRESETS.map(item => ({ value: item.id, label: item.label }))}
        onSelect={value => {
          const preset = S3_PRESETS.find(item => item.id === value)
          if (preset) {
            setS3PresetOverride(preset.id)
            patch({ s3Region: preset.regionPlaceholder })
          }
          setPicker(null)
        }}
        onClose={() => setPicker(null)}
      />
      <PickerSheet
        open={picker === 'urlStyle'}
        title={t('地址风格')}
        value={s3UrlStyleOption.id}
        options={S3_URL_STYLE_OPTIONS.map(item => ({ value: item.id, label: item.label }))}
        onSelect={value => {
          patch({ s3UrlStyle: value || S3_URL_STYLE_AUTO })
          setPicker(null)
        }}
        onClose={() => setPicker(null)}
      />
      <PickerSheet
        open={picker === 'interval'}
        title={t('最小自动上传间隔')}
        value={String(form.autoSyncIntervalMinutes)}
        options={intervalOptions}
        onSelect={value => {
          patch({ autoSyncIntervalMinutes: Number(value) })
          setPicker(null)
        }}
        onClose={() => setPicker(null)}
      />
    </>
  )
}
