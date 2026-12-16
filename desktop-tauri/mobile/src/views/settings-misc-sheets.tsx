/**
 * 手机端设置杂项抽屉（G-21 / S-10 / S-13 / S-14 / N-15）。
 * 运行日志抽屉的增强（N-14）在 `SettingsSheets.tsx` 的 LogsSheet 内。
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import { ApiError } from '../core/client'
import { copyText } from '../core/format'
import { locale, t } from '../core/i18n'
import { openExternalUrl } from '../core/servers'
import {
  fetchBranding,
  fetchCaptchaSettings,
  fetchPanelAccount,
  fetchProviderDocs,
  saveBranding,
  saveCaptchaSettings,
} from '../core/settings-misc-api'
import {
  BRANDING_LOGO_TYPES,
  brandingLogoFileError,
  brandingNameError,
  buildBrandingPatch,
  buildTurnstilePatch,
  COMMUNITY_TELEGRAM_URL,
  DEFAULT_BRANDING_NAME,
  estimateDataUrlBytes,
  FEEDBACK_URLS,
  MAX_BRANDING_LOGO_BYTES,
  OFFICIAL_WEBSITE_URL,
  parseCaptchaHostnames,
  providerCapabilityTone,
  providerPackDescription,
  providerRowNotes,
  QQ_GROUP_NUMBERS,
  SOURCE_REPO_URL,
  turnstileConfigured,
  validateTurnstileInput,
  type Branding,
  type CaptchaProvider,
  type CaptchaSettings,
  type PanelAccount,
  type TurnstileInputError,
} from '../core/settings-misc'
import { store } from '../core/store'
import {
  BottomSheet,
  CommonCard,
  CommonSwitch,
  EmptyBlock,
  ListGroup,
  ListItem,
  SectionHeader,
  SegmentedControl,
  TonalChip,
} from '../ui/components'
import { GlyphIcon } from '../ui/icons'
import { AdminLockCard } from '../ui/admin-lock'
import { useCanWrite } from '../ui/useCanWrite'
import type {
  PluginProviderDocumentation,
  ProviderCapabilityKey,
  ProviderCapabilityStatus,
} from '../../../ui-shared/provider-docs'

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/* ─── G-21 机器人校验 ─────────────────────────────────────── */

function turnstileErrorText(code: TurnstileInputError): string {
  switch (code) {
    case 'site_key_required':
      return t('请填写 Turnstile 站点密钥')
    case 'secret_required':
      return t('请填写 Turnstile 服务端密钥')
    case 'hostnames_required':
      return t('请填写 Turnstile 允许的域名')
    default:
      return t('允许的域名不能包含协议、端口、路径或通配符')
  }
}

export function CaptchaSheet({ onClose }: { onClose: () => void }) {
  const [saved, setSaved] = useState<CaptchaSettings | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [denied, setDenied] = useState(false)
  const canWrite = useCanWrite()
  const [editingTurnstile, setEditingTurnstile] = useState(false)
  const [siteKey, setSiteKey] = useState('')
  const [secretKey, setSecretKey] = useState('')
  const [hostnamesText, setHostnamesText] = useState('')
  const [formError, setFormError] = useState('')
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  const accept = (value: CaptchaSettings, resetForm = true) => {
    setSaved(value)
    if (!resetForm) return
    setSiteKey(value.turnstileSiteKey)
    setHostnamesText(value.turnstileHostnames.join('\n'))
    setSecretKey('')
    setEditingTurnstile(false)
    setFormError('')
  }

  const load = async () => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const next = await fetchCaptchaSettings()
      if (alive.current) {
        setDenied(false)
        accept(next)
      }
    } catch (failure) {
      if (alive.current) {
        if (failure instanceof ApiError && (failure.status === 401 || failure.status === 403)) {
          setDenied(true)
          setError('')
        } else {
          setError(errorText(failure))
        }
      }
    } finally {
      if (alive.current) setBusy(false)
    }
  }

  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const save = async (
    patch: Parameters<typeof saveCaptchaSettings>[0],
    throwOnError = false,
    resetForm = true,
  ): Promise<boolean> => {
    if (busy) return false
    setBusy(true)
    setError('')
    try {
      const next = await saveCaptchaSettings(patch)
      if (alive.current) {
        setDenied(false)
        accept(next, resetForm)
        store.toast(t('机器人校验设置已保存'), 'success')
      }
      return true
    } catch (failure) {
      const message = errorText(failure)
      if (failure instanceof ApiError && (failure.status === 401 || failure.status === 403)) {
        if (alive.current) {
          setDenied(true)
          setError('')
          setFormError('')
        }
        return false
      }
      if (throwOnError) {
        if (alive.current) setFormError(message)
      } else if (alive.current) {
        setError(message)
      }
      return false
    } finally {
      if (alive.current) setBusy(false)
    }
  }

  const provider: CaptchaProvider = saved?.captchaProvider || 'altcha'
  const turnstileReady = saved ? turnstileConfigured(saved) : false
  const providerChoice: CaptchaProvider = editingTurnstile ? 'turnstile' : provider
  const editable = canWrite && !denied
  const locked = busy || !saved || !editable

  async function selectProvider(next: CaptchaProvider) {
    if (locked || next === providerChoice) return
    if (next === 'altcha') {
      await save({ captchaProvider: 'altcha' })
      return
    }
    if (!turnstileReady) {
      setFormError('')
      setEditingTurnstile(true)
      return
    }
    const ok = await save({ captchaProvider: 'turnstile' })
    if (!ok) setEditingTurnstile(true)
  }

  const submitTurnstile = async () => {
    if (locked) return
    setFormError('')
    const hostnames = parseCaptchaHostnames(hostnamesText)
    const invalid = validateTurnstileInput({
      siteKey,
      secretKey,
      secretSet: Boolean(saved?.turnstileSecretSet),
      hostnames,
    })
    if (invalid) {
      setFormError(turnstileErrorText(invalid))
      return
    }
    const patch = buildTurnstilePatch({
      siteKey,
      secretKey,
      secretSet: Boolean(saved?.turnstileSecretSet),
      hostnames,
    })
    await save(patch, true)
  }

  return (
    <BottomSheet
      open
      title={t('机器人校验')}
      onClose={onClose}
      actions={
        <button
          type='button'
          className='fc-btn is-sm is-pill'
          disabled={busy}
          onClick={() => void load()}
        >
          {t('刷新')}
        </button>
      }
    >
      {!editable ? (
        <AdminLockCard onLogin={() => { onClose(); store.openAuth() }} />
      ) : (
      <>
      <CommonCard>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 14.5, fontWeight: 600 }}>{t('桌面端登录 / 注册')}</div>
            <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', marginTop: 2 }}>
              {t('本机桌面托管面板')}
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
            {saved?.localPanel ? <TonalChip tone='primary'>{t('当前使用')}</TonalChip> : null}
            <CommonSwitch
              checked={saved?.captchaDesktop === true}
              disabled={locked}
              onChange={next => void save({ captchaDesktop: next }, false, false)}
            />
          </div>
        </div>
        <div
          style={{
            height: 1,
            background: 'var(--fc-divider, var(--fc-border))',
            opacity: 0.6,
          }}
        />
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 14.5, fontWeight: 600 }}>{t('网页端登录 / 注册')}</div>
            <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', marginTop: 2 }}>
              {t('Docker / 服务端面板，建议开启')}
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
            {saved && !saved.localPanel ? <TonalChip tone='primary'>{t('当前使用')}</TonalChip> : null}
            <CommonSwitch
              checked={saved?.captchaWeb === true}
              disabled={locked}
              onChange={next => void save({ captchaWeb: next }, false, false)}
            />
          </div>
        </div>
      </CommonCard>

      <SectionHeader title={t('验证方式')} />
      <CommonCard>
        <SegmentedControl<CaptchaProvider>
          inCard
          options={[
            { id: 'altcha', label: t('ALTCHA（本地验证）') },
            { id: 'turnstile', label: 'Cloudflare Turnstile' },
          ]}
          value={providerChoice}
          onChange={next => void selectProvider(next)}
        />
        <div style={{ fontSize: 12, lineHeight: 1.5, color: 'var(--fc-text-secondary)' }}>
          {providerChoice === 'altcha'
            ? t('浏览器在本地完成计算，不需要第三方密钥，也不依赖外部验证服务。')
            : t('由 Cloudflare 提供验证，需要浏览器与网关均能连接 Cloudflare。验证失败或服务不可用时不会自动放行。')}
        </div>
        {provider === 'turnstile' || editingTurnstile ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            {turnstileReady ? (
              <TonalChip tone='success'>
                {t('已配置 {n} 个域名', { n: saved?.turnstileHostnames.length || 0 })}
              </TonalChip>
            ) : (
              <TonalChip tone='warning'>{t('待配置密钥')}</TonalChip>
            )}
            {!editingTurnstile ? (
              <button
                type='button'
                className='fc-btn is-sm is-pill'
                disabled={locked}
                onClick={() => {
                  setSiteKey(saved?.turnstileSiteKey || '')
                  setHostnamesText((saved?.turnstileHostnames || []).join('\n'))
                  setSecretKey('')
                  setFormError('')
                  setEditingTurnstile(true)
                }}
              >
                {t('配置密钥与域名')}
              </button>
            ) : null}
            {editingTurnstile ? (
              <button
                type='button'
                className='fc-btn is-sm is-pill'
                disabled={busy}
                onClick={() => setEditingTurnstile(false)}
              >
                {t('取消')}
              </button>
            ) : null}
          </div>
        ) : null}
      </CommonCard>

      {editingTurnstile ? (
        <CommonCard>
          <div style={{ fontSize: 14.5, fontWeight: 700 }}>{t('配置 Cloudflare Turnstile')}</div>
          <div style={{ fontSize: 12, lineHeight: 1.5, color: 'var(--fc-text-secondary)' }}>
            {t('请在 Cloudflare 创建 Turnstile 组件，建议选择 Managed 模式，并添加面板实际使用的域名。')}
          </div>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)' }}>
              {t('站点密钥（Site Key）')}
            </span>
            <input
              type='text'
              className='fc-input'
              autoComplete='off'
              maxLength={512}
              placeholder='0x4AAAAAAA...'
              value={siteKey}
              disabled={busy}
              onChange={event => setSiteKey(event.target.value)}
            />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)' }}>
              {t('服务端密钥（Secret Key）')}
            </span>
            <input
              type='password'
              className='fc-input'
              autoComplete='off'
              placeholder={
                saved?.turnstileSecretSet ? t('已保存，留空则不修改') : t('请输入服务端密钥')
              }
              value={secretKey}
              disabled={busy}
              onChange={event => setSecretKey(event.target.value)}
            />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)' }}>
              {t('允许的域名')}
            </span>
            <textarea
              className='fc-input'
              rows={3}
              placeholder='panel.example.com'
              value={hostnamesText}
              disabled={busy}
              onChange={event => setHostnamesText(event.target.value)}
            />
            <span style={{ fontSize: 11.5, lineHeight: 1.45, color: 'var(--fc-text-tertiary)' }}>
              {t('每行一个域名，不填协议、端口或路径；与 Cloudflare 中的配置一致，服务端按完整域名匹配。手机 App 使用所连接网关的域名。')}
            </span>
          </label>
          {formError ? (
            <div style={{ fontSize: 12.5, color: 'var(--fc-danger)', whiteSpace: 'pre-wrap' }}>
              {formError}
            </div>
          ) : null}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
            <span style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
              {t('切回 ALTCHA 后密钥仍会保留，方便再次启用。')}
            </span>
            <button
              type='button'
              className='fc-btn is-primary is-sm is-pill'
              disabled={busy}
              onClick={() => void submitTurnstile()}
            >
              {busy ? t('保存中…') : t('保存并启用')}
            </button>
          </div>
        </CommonCard>
      ) : null}

      {error || saved?.error ? (
        <div style={{ fontSize: 12.5, color: 'var(--fc-danger)', whiteSpace: 'pre-wrap' }}>
          {error || saved?.error}
        </div>
      ) : null}
      <div style={{ fontSize: 11.5, lineHeight: 1.55, color: 'var(--fc-text-tertiary)' }}>
        {t('仅影响面板登录与注册，不影响 API Key 调用。保存后生效，已登录会话不会退出。')}
      </div>
      </>
      )}
    </BottomSheet>
  )
}

/* ─── S-10 品牌设置 ───────────────────────────────────────── */

export function BrandingSheet({ onClose }: { onClose: () => void }) {
  const [saved, setSaved] = useState<Branding | null>(null)
  const [name, setName] = useState('')
  const [logo, setLogo] = useState<string | null | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [denied, setDenied] = useState(false)
  const canWrite = useCanWrite()
  const fileRef = useRef<HTMLInputElement | null>(null)
  const alive = useRef(true)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  const load = async () => {
    setLoading(true)
    setError('')
    try {
      const next = await fetchBranding()
      if (!alive.current) return
      setDenied(false)
      setSaved(next)
      setName(next.displayName)
      setLogo(undefined)
    } catch (failure) {
      if (alive.current) {
        if (failure instanceof ApiError && (failure.status === 401 || failure.status === 403)) {
          setDenied(true)
          setError('')
        } else {
          setError(errorText(failure))
        }
      }
    } finally {
      if (alive.current) setLoading(false)
    }
  }

  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const pickLogo = async (file?: File) => {
    if (!file || busy) return
    setError('')
    const invalid = brandingLogoFileError({ type: file.type, size: file.size })
    if (invalid === 'type') {
      setError(t('Logo 仅支持 PNG、JPG、WebP 图片'))
      return
    }
    if (invalid === 'empty') {
      setError(t('无法读取图片，请重新选择'))
      return
    }
    if (invalid === 'too_large') {
      setError(t('Logo 不能超过 2 MiB'))
      return
    }
    setBusy(true)
    try {
      const data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () =>
          typeof reader.result === 'string'
            ? resolve(reader.result)
            : reject(new Error(t('无法读取图片，请重新选择')))
        reader.onerror = () => reject(new Error(t('无法读取图片，请重新选择')))
        reader.readAsDataURL(file)
      })
      if (estimateDataUrlBytes(data) > MAX_BRANDING_LOGO_BYTES) {
        setError(t('Logo 不能超过 2 MiB'))
        return
      }
      if (alive.current) setLogo(data)
    } catch (failure) {
      if (alive.current) {
        if (failure instanceof ApiError && (failure.status === 401 || failure.status === 403)) {
          setDenied(true)
          setError('')
        } else {
          setError(errorText(failure))
        }
      }
    } finally {
      if (alive.current) setBusy(false)
    }
  }

  const save = async () => {
    if (busy || loading) return
    setError('')
    const invalid = brandingNameError(name)
    if (invalid === 'too_long') {
      setError(t('显示名称最多 64 个字符'))
      return
    }
    if (invalid === 'control_chars') {
      setError(t('显示名称不能包含换行或控制字符'))
      return
    }
    setBusy(true)
    try {
      const value = await saveBranding(buildBrandingPatch(name, logo))
      if (!alive.current) return
      setSaved(value)
      setName(value.displayName)
      setLogo(undefined)
      store.toast(t('品牌设置已保存'), 'success')
    } catch (failure) {
      if (alive.current) {
        if (failure instanceof ApiError && (failure.status === 401 || failure.status === 403)) {
          setDenied(true)
          setError('')
        } else {
          setError(errorText(failure))
        }
      }
    } finally {
      if (alive.current) setBusy(false)
    }
  }

  const previewName = name.trim() || DEFAULT_BRANDING_NAME
  const previewLogoUrl = logo === undefined ? saved?.logoUrl || null : logo
  const editable = canWrite && !denied
  const locked = busy || loading || !saved || !editable

  return (
    <BottomSheet
      open
      title={t('品牌设置')}
      onClose={onClose}
      footer={
        <div style={{ display: 'flex', gap: 10, width: '100%' }}>
          <button
            type='button'
            className='fc-btn'
            style={{ flex: 1 }}
            disabled={locked}
            onClick={() => {
              setName(DEFAULT_BRANDING_NAME)
              setLogo(null)
              setError('')
            }}
          >
            {t('恢复默认品牌')}
          </button>
          <button
            type='button'
            className='fc-btn is-primary'
            style={{ flex: 1 }}
            disabled={locked}
            onClick={() => void save()}
          >
            {busy ? t('保存中…') : t('保存')}
          </button>
        </div>
      }
    >
      <div style={{ fontSize: 12, lineHeight: 1.5, color: 'var(--fc-text-secondary)' }}>
        {t('自定义网站和应用界面中显示的名称与 Logo。')}
      </div>
      {!editable ? <AdminLockCard onLogin={() => { onClose(); store.openAuth() }} /> : null}
      <CommonCard>
        <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
          <div
            style={{
              width: 48,
              height: 48,
              borderRadius: 14,
              background: 'var(--fc-inset)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              overflow: 'hidden',
              flexShrink: 0,
            }}
          >
            {previewLogoUrl ? (
              <img
                src={previewLogoUrl}
                alt={previewName}
                style={{ width: '100%', height: '100%', objectFit: 'cover' }}
              />
            ) : (
              <span style={{ fontSize: 20, fontWeight: 700, color: 'var(--fc-text-secondary)' }}>
                {Array.from(previewName)[0] || 'A'}
              </span>
            )}
          </div>
          <div style={{ minWidth: 0 }}>
            <div
              style={{
                fontSize: 16,
                fontWeight: 700,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {previewName}
            </div>
            <div style={{ fontSize: 12, color: 'var(--fc-text-tertiary)' }}>{t('品牌预览')}</div>
          </div>
        </div>
      </CommonCard>

      <CommonCard>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)' }}>
            {t('显示名称')}
          </span>
          <input
            type='text'
            className='fc-input'
            value={name}
            disabled={locked}
            autoComplete='off'
            placeholder='Agent2API'
            onChange={event => setName(event.target.value)}
          />
          <span style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
            {t('最多 64 个字符，留空恢复为 Agent2API。')}
          </span>
        </label>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <span style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)' }}>
            {t('品牌 Logo')}
          </span>
          <input
            ref={fileRef}
            type='file'
            accept={BRANDING_LOGO_TYPES.join(',')}
            style={{ display: 'none' }}
            disabled={locked}
            onChange={event => {
              const selected = event.target.files?.[0]
              event.target.value = ''
              void pickLogo(selected)
            }}
          />
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              type='button'
              className='fc-btn is-tonal is-sm is-pill'
              disabled={locked}
              onClick={() => fileRef.current?.click()}
            >
              {t('上传 Logo')}
            </button>
            <button
              type='button'
              className='fc-btn is-sm is-pill'
              disabled={locked || !previewLogoUrl}
              onClick={() => setLogo(null)}
            >
              {t('恢复默认 Logo')}
            </button>
          </div>
          <span style={{ fontSize: 11.5, lineHeight: 1.5, color: 'var(--fc-text-tertiary)' }}>
            {t('支持 PNG、JPG、WebP，最大 2 MiB、4096 × 4096 像素；自动缩小至 512 像素以内，建议使用正方形图片。')}
          </span>
        </div>
      </CommonCard>

      <div style={{ fontSize: 11.5, lineHeight: 1.55, color: 'var(--fc-text-tertiary)' }}>
        {t('保存在当前网关，登录页也会公开显示。不会更改安装包、快捷方式、系统托盘图标或软件版本信息。')}
      </div>
      {error ? (
        <div style={{ fontSize: 12.5, color: 'var(--fc-danger)', wordBreak: 'break-word' }}>
          {error}
        </div>
      ) : null}
      {!saved && error ? (
        <button type='button' className='fc-btn is-sm is-pill' onClick={() => void load()}>
          {t('重试')}
        </button>
      ) : null}
    </BottomSheet>
  )
}

/* ─── S-13 管理员账号与重置说明 ───────────────────────────── */

export function AdminAccountSheet({ onClose }: { onClose: () => void }) {
  const [account, setAccount] = useState<PanelAccount | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  const load = async () => {
    setLoading(true)
    setError('')
    try {
      const next = await fetchPanelAccount()
      if (alive.current) setAccount(next)
    } catch (failure) {
      if (alive.current) setError(errorText(failure))
    } finally {
      if (alive.current) setLoading(false)
    }
  }

  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const initial = (account?.username?.trim().slice(0, 1) || 'A').toUpperCase()

  return (
    <BottomSheet open title={t('管理员账号')} onClose={onClose}>
      <SectionHeader title={t('管理员账号')} />
      <CommonCard>
        {loading ? (
          <div style={{ fontSize: 13, color: 'var(--fc-text-secondary)' }}>—</div>
        ) : error ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ fontSize: 12.5, color: 'var(--fc-danger)' }}>
              {t('未能读取账户信息，请稍后重试')}
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', wordBreak: 'break-word' }}>
              {error}
            </div>
            <button type='button' className='fc-btn is-sm is-pill' onClick={() => void load()}>
              {t('重试')}
            </button>
          </div>
        ) : account?.registered ? (
          <>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <div
                style={{
                  width: 38,
                  height: 38,
                  borderRadius: 12,
                  background: 'var(--fc-primary-soft, var(--fc-inset))',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: 15,
                  fontWeight: 700,
                  color: 'var(--fc-primary)',
                  flexShrink: 0,
                }}
              >
                {initial}
              </div>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ fontSize: 14.5, fontWeight: 700, wordBreak: 'break-all' }}>
                  {account.username || '—'}
                </div>
                <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', marginTop: 2 }}>
                  {t('修改密码后其他设备会话将失效，当前会话保留')}
                </div>
              </div>
              <TonalChip tone={account.loginEnabled ? 'success' : 'neutral'}>
                {account.loginEnabled ? t('已启用登录') : t('已关闭登录')}
              </TonalChip>
            </div>
          </>
        ) : (
          <div style={{ fontSize: 12.5, lineHeight: 1.55, color: 'var(--fc-text-secondary)' }}>
            <TonalChip>{t('未注册')}</TonalChip>{' '}
            {t('尚未注册管理员。开启「网关 → 网络访问 → 允许其他设备访问网关」时会引导注册，也可以从登录页注册。')}
          </div>
        )}
      </CommonCard>

      <SectionHeader title={t('忘记密码？查看重置管理员说明')} />
      <CommonCard>
        <div style={{ fontSize: 12.5, lineHeight: 1.6, color: 'var(--fc-text-secondary)' }}>
          {t('忘记密码时无法在界面里找回：需要停掉程序后，从数据库删除管理员记录（kv 表的 panelAdmin 键），重启后按首次使用重新注册。具体命令与各形态的库文件路径见 docs 目录下的「重置管理员」文档。')}
        </div>
        <div
          style={{
            fontSize: 12.5,
            lineHeight: 1.55,
            color: 'var(--fc-danger)',
            fontWeight: 600,
          }}
        >
          {t('重置会清空管理员账号与密码，面板将回到「未注册」状态。')}
        </div>
      </CommonCard>
    </BottomSheet>
  )
}

/* ─── N-15 提供商能力适配表 ───────────────────────────────── */

const PROVIDER_CAPABILITY_COLUMNS: ReadonlyArray<{ key: ProviderCapabilityKey; label: () => string }> = [
  { key: 'chat', label: () => t('LLM 请求') },
  { key: 'refresh', label: () => t('Token 自动续期') },
  { key: 'model_refresh', label: () => t('在线模型列表') },
  { key: 'usage', label: () => t('余额查询') },
  { key: 'checkin', label: () => t('签到') },
  { key: 'claims', label: () => t('领取类') },
]

function capabilityStatusLabel(status: ProviderCapabilityStatus | undefined): string {
  switch (status) {
    case 'supported':
      return t('支持')
    case 'implemented_unverified':
      return t('已实现，待实测')
    case 'unsupported':
      return t('不支持')
    case 'not_applicable':
      return t('无此概念')
    default:
      return t('未声明')
  }
}

function CapabilityGrid({
  pack,
  currentLocale,
}: {
  pack: PluginProviderDocumentation
  currentLocale: string
}) {
  const labels = useMemo(
    () =>
      Object.fromEntries(
        PROVIDER_CAPABILITY_COLUMNS.map(column => [column.key, column.label()]),
      ) as Record<ProviderCapabilityKey, string>,
    [],
  )
  return (
    <>
      {pack.providers.map(provider => {
        const notes = providerRowNotes(provider, currentLocale, labels)
        return (
          <div
            key={provider.id}
            className='fc-inner-block'
            style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 13.5, fontWeight: 700 }}>{t(provider.label)}</span>
              {!provider.enabled ? <TonalChip>{t('已停用')}</TonalChip> : null}
              {provider.enabled && !provider.loaded ? <TonalChip>{t('未加载')}</TonalChip> : null}
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 6 }}>
              {PROVIDER_CAPABILITY_COLUMNS.map(column => {
                const status = provider.capabilities?.[column.key]?.status || 'undeclared'
                return (
                  <div
                    key={column.key}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 6,
                      padding: '6px 8px',
                      borderRadius: 10,
                      background: 'var(--fc-inset)',
                      minWidth: 0,
                    }}
                  >
                    <span style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)' }}>
                      {column.label()}
                    </span>
                    <TonalChip tone={providerCapabilityTone(status)}>
                      {capabilityStatusLabel(status)}
                    </TonalChip>
                  </div>
                )
              })}
            </div>
            <div style={{ fontSize: 11.5, lineHeight: 1.5, color: 'var(--fc-text-tertiary)' }}>
              {notes.length ? (
                notes.map(note => <div key={note}>{note}</div>)
              ) : (
                <span>—</span>
              )}
            </div>
          </div>
        )
      })}
    </>
  )
}

export function ProviderDocsSheet({ onClose }: { onClose: () => void }) {
  const [packs, setPacks] = useState<PluginProviderDocumentation[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  const load = async () => {
    setLoading(true)
    setError('')
    try {
      const res = await fetchProviderDocs()
      if (alive.current) setPacks(res.packs)
    } catch (failure) {
      if (alive.current) setError(errorText(failure))
    } finally {
      if (alive.current) setLoading(false)
    }
  }

  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const currentLocale = locale()

  return (
    <BottomSheet
      open
      title={t('提供商能力适配表')}
      onClose={onClose}
      actions={
        <button
          type='button'
          className='fc-btn is-sm is-pill'
          disabled={loading}
          onClick={() => void load()}
        >
          {t('刷新')}
        </button>
      }
    >
      {error ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ fontSize: 12.5, color: 'var(--fc-danger)', wordBreak: 'break-word' }}>
            {t('读取提供商能力表失败：{error}', { error })}
          </div>
          <button type='button' className='fc-btn is-sm is-pill' onClick={() => void load()}>
            {t('重试')}
          </button>
        </div>
      ) : null}
      {loading && packs.length === 0 && !error ? (
        <div style={{ fontSize: 13, color: 'var(--fc-text-secondary)' }}>—</div>
      ) : null}
      {!loading && !error && packs.length === 0 ? (
        <EmptyBlock icon='cube' title={t('暂无提供商能力数据')} />
      ) : null}
      {packs.map(pack => (
        <CommonCard key={pack.id}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 15, fontWeight: 700 }}>
              {pack.id === 'builtin-subscriptions' ? t('本体订阅') : t(pack.name)}
            </span>
            <TonalChip>v{pack.version}</TonalChip>
          </div>
          {providerPackDescription(pack, currentLocale) ? (
            <div style={{ fontSize: 12, lineHeight: 1.5, color: 'var(--fc-text-secondary)' }}>
              {providerPackDescription(pack, currentLocale)}
            </div>
          ) : null}
          <CapabilityGrid pack={pack} currentLocale={currentLocale} />
        </CommonCard>
      ))}
      {packs.length > 0 ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5, lineHeight: 1.5, color: 'var(--fc-text-tertiary)' }}>
          <span>{t('✓ 支持 · ✗ 不支持 · — 无此概念 · ? 未声明')}</span>
          <span>{t('已实现，待实测：仅表示代码已接入，尚未通过真实账号验证。')}</span>
          <span>{t('在线模型列表指自动拉取上游目录；仅有静态模型清单不算在线支持。')}</span>
          <span>{t('未声明表示网关本体或插件没有提供明确结论，不等于不支持。')}</span>
        </div>
      ) : null}
    </BottomSheet>
  )
}

/* ─── S-14 反馈 / 交流群静态入口 ──────────────────────────── */

export function AboutLinksSheet({
  section,
  onClose,
}: {
  section: 'feedback' | 'community'
  onClose: () => void
}) {
  if (section === 'feedback') {
    return (
      <BottomSheet open title={t('反馈与需求')} onClose={onClose}>
        <div style={{ fontSize: 12, lineHeight: 1.55, color: 'var(--fc-text-secondary)' }}>
          {t('点下面的入口会用系统默认浏览器打开 GitHub 的对应表单（需要 GitHub 账号，模板已预设好，填完直接提交即可）。')}
        </div>
        <ListGroup>
          <ListItem
            icon='edit'
            title={t('问题反馈')}
            subtitle={t('遇到 Bug、报错或异常行为')}
            trailing={
              <button
                type='button'
                className='fc-btn is-tonal is-sm is-pill'
                onClick={() => void openExternalUrl(FEEDBACK_URLS.bug)}
              >
                {t('去反馈')}
              </button>
            }
          />
          <ListItem
            icon='spark'
            title={t('功能建议')}
            subtitle={t('想要的新功能或改进想法')}
            trailing={
              <button
                type='button'
                className='fc-btn is-tonal is-sm is-pill'
                onClick={() => void openExternalUrl(FEEDBACK_URLS.feature)}
              >
                {t('提建议')}
              </button>
            }
          />
          <ListItem
            icon='cube'
            title={t('请求提供商 / 模型支持')}
            subtitle={t('希望接入新的提供商或模型')}
            trailing={
              <button
                type='button'
                className='fc-btn is-tonal is-sm is-pill'
                onClick={() => void openExternalUrl(FEEDBACK_URLS.provider)}
              >
                {t('去申请')}
              </button>
            }
          />
        </ListGroup>
      </BottomSheet>
    )
  }
  return (
    <BottomSheet open title={t('加入交流群')} onClose={onClose}>
      <div style={{ fontSize: 12.5, lineHeight: 1.55, color: 'var(--fc-text-secondary)' }}>
        {t('遇到问题或有使用心得，欢迎到群里交流。')}
      </div>
      <ListGroup>
        {QQ_GROUP_NUMBERS.map((group, index) => (
          <ListItem
            key={group}
            icon='chat'
            title={t('QQ 群 {n}', { n: index + 1 })}
            subtitle={group}
            trailing={
              <span style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
                {t('点击复制群号')}
              </span>
            }
            onClick={() => {
              void copyText(group).then(ok => {
                store.toast(
                  ok
                    ? t('已复制群号 {group}', { group })
                    : t('复制失败，请手动选择复制'),
                  ok ? 'success' : 'danger',
                )
              })
            }}
          />
        ))}
        <ListItem
          icon='link'
          title={t('Telegram 群')}
          subtitle={t('点击在浏览器中打开')}
          chevron
          onClick={() => void openExternalUrl(COMMUNITY_TELEGRAM_URL)}
        />
      </ListGroup>
      <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
        {t('在 QQ 里搜索群号即可加入。')}
      </div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button
          type='button'
          className='fc-btn is-sm is-pill'
          onClick={() => void openExternalUrl(OFFICIAL_WEBSITE_URL)}
        >
          <GlyphIcon name='globe' size={15} />
          <span>{t('访问官网')}</span>
        </button>
        <button
          type='button'
          className='fc-btn is-sm is-pill'
          onClick={() => void openExternalUrl(SOURCE_REPO_URL)}
        >
          <GlyphIcon name='spark' size={15} />
          <span>{t('开源仓库')}</span>
        </button>
      </div>
    </BottomSheet>
  )
}
