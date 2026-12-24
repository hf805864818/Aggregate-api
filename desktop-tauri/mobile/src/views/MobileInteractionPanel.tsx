import { useCallback, useEffect, useRef, useState } from 'react'
import { isAlicom4Config, isAliyunConfig, resolveLoginQrSrc } from '../../../ui-shared/plugin-captcha-frames'
import {
  fetchLoginInteraction,
  submitDynamicCallback,
  submitLoginInteraction,
  type DynamicLoginMethod,
  type DynamicLoginStart,
  type GenericInteractionStep,
  type ManagedInteractionStep,
} from '../core/api'
import { cancelInAppAuth, isInAppAuthAvailable, openInAppAuth, openMobileWebAuth } from '../core/mobile-browser-login'
import {
  callbackSaved,
  buildCookieHeader,
  extractCallbackTargets,
  isCookieCaptureFlow,
  mobileWebAuthOf,
} from '../core/mobile-login-model'
import { copyText } from '../core/format'
import { t } from '../core/i18n'
import { formatLoginError } from '../core/login-browser-hint'
import { apiBase, listServers, normalizeBase, openExternalUrl, setActiveServer } from '../core/servers'
import { store } from '../core/store'
import { CommonCard } from '../ui/components'
import { PickerSheet, PickerTrigger } from '../ui/pickers'
import { MobileAlicom4Captcha, MobileAliyunCaptcha, MobileGeetestCaptcha } from './MobileCaptcha'
import { MobileManagedStep } from './MobileManagedLogin'

type Props = {
  flow: DynamicLoginStart
  method?: DynamicLoginMethod
  statusMsg: string
  onBusyChange: (busy: boolean) => void
  gatewayBase?: string
  autoOpenInApp?: boolean
  onSaved: (state: string) => void
  onCancel: () => void
}

export function MobileInteractionPanel({ flow, method, statusMsg, onBusyChange, onCancel, onSaved, gatewayBase, autoOpenInApp = true }: Props) {
  const [gatewayEventTick, setGatewayEventTick] = useState(0)
  // setActiveServer 发管理会话事件，不推进 store.revision；这里订阅以立即重算 gatewayMismatch。
  useEffect(() => {
    const onChange = () => setGatewayEventTick(value => value + 1)
    window.addEventListener('wb:management-session-changed', onChange)
    return () => window.removeEventListener('wb:management-session-changed', onChange)
  }, [])
  const stateToken = flow.state || flow.flow || ''
  const [interaction, setInteraction] = useState<GenericInteractionStep | ManagedInteractionStep | null>(null)
  const [values, setValues] = useState<Record<string, string>>({})
  const [selectOpen, setSelectOpen] = useState('')
  const [captcha, setCaptcha] = useState<unknown>(null)
  const [captchaGeneration, setCaptchaGeneration] = useState(0)
  const [callbackText, setCallbackText] = useState('')
  const [nextAuthUrl, setNextAuthUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const [inAppBusy, setInAppBusy] = useState(false)
  const isManaged = interaction?.type === 'managed'
  const [error, setError] = useState('')
  // gatewayEventTick 仅用于订阅管理会话事件触发重算，不写入 UI。
  void gatewayEventTick
  const gatewayMismatch = Boolean(gatewayBase && normalizeBase(apiBase()) !== normalizeBase(gatewayBase))
  const restoreOriginalGateway = () => {
    const own = listServers().find(item => normalizeBase(item.base) === normalizeBase(gatewayBase || ''))
    if (own) setActiveServer(own.id)
    else setError('原网关连接已移除，请取消登录并重新连接原网关后再试')
  }
  const inAppAvailable = useRef(isInAppAuthAvailable()).current
  const captureCookies = isCookieCaptureFlow(flow, method)
  const mobileAuth = mobileWebAuthOf(flow, method)
  const isMobileWebAuth = Boolean(inAppAvailable && mobileAuth)

  const alive = useRef(true)
  const submitting = useRef(false)
  const signature = useRef('')
  const generation = useRef(0)
  const readAbort = useRef<AbortController | null>(null)

  const refresh = useCallback(async () => {
    if (gatewayMismatch || !stateToken || submitting.current || readAbort.current) return
    const token = generation.current
    const controller = new AbortController()
    readAbort.current = controller
    try {
      const result = await fetchLoginInteraction(stateToken, controller.signal, gatewayBase)
      if (!alive.current || generation.current !== token || submitting.current || controller.signal.aborted) return
      if (!result.interaction || result.interaction.type === 'sms') {
        if (signature.current !== 'null') {
          signature.current = 'null'
          setInteraction(null)
        }
        return
      }
      const next = JSON.stringify(result.interaction)
      if (signature.current !== next) {
        signature.current = next
        setInteraction(result.interaction)
        setValues({})
        setCaptcha(null)
        setError('')
      }
    } catch {
      /* waitDynamicLogin handles terminal status */
    } finally {
      if (readAbort.current === controller) readAbort.current = null
    }
  }, [stateToken, gatewayMismatch])

  useEffect(() => {
    alive.current = true
    generation.current += 1
    signature.current = ''
    setInteraction(null)
    setValues({})
    setCaptcha(null)
    setError('')
    setCallbackText('')
    setNextAuthUrl('')
    if (!stateToken) return () => { alive.current = false }
    void refresh()
    const timer = window.setInterval(() => void refresh(), 1500)
    return () => {
      alive.current = false
      generation.current += 1
      readAbort.current?.abort()
      readAbort.current = null
      window.clearInterval(timer)
      // A2A-MOBILE-LOGIN-WAIT-FIX: 面板卸载/切换流程时关闭 App 内登录窗口，避免遗留可操作的旧会话。
      void cancelInAppAuth()
    }
  }, [stateToken, refresh])

  // A2A-MOBILE-AUTH-PLUGIN-FIX：mobileAuth 方式进入后自动打开 App 内官方登录页，
  // 用户不必再点第二次；同一 state 只自动发起一次，失败后由错误提示与重试按钮接管。
  const mobileAutoRef = useRef('')
  useEffect(() => {
    if (!stateToken || !isMobileWebAuth || gatewayMismatch || mobileAutoRef.current === stateToken) return
    mobileAutoRef.current = stateToken
    void handleMobileWebAuth()
  }, [stateToken, mobileAuth?.url, inAppAvailable, gatewayMismatch])

  // A2A-AUTH-INAPP-RESTORE-FIX：普通 OAuth 在原生 App 内默认直接打开 App 内登录 WebView，
  // 不再要求用户再找“在 App 内登录”按钮；同一登录任务只自动打开一次，失败/取消后保留重试按钮。
  const autoInAppRef = useRef('')
  const authLinkForAuto = nextAuthUrl || flow.authUrl || flow.url || ''
  useEffect(() => {
    if (!stateToken || !inAppAvailable || !autoOpenInApp || isMobileWebAuth || gatewayMismatch || isManaged) return
    if (!authLinkForAuto || autoInAppRef.current === stateToken) return
    autoInAppRef.current = stateToken
    void handleInAppLogin(authLinkForAuto)
  }, [stateToken, inAppAvailable, autoOpenInApp, isMobileWebAuth, gatewayMismatch, isManaged, authLinkForAuto])

  const handleSubmitStep = async () => {
    if (gatewayMismatch || !interaction || interaction.type === 'managed' || !stateToken || busy) return
    submitting.current = true
    readAbort.current?.abort()
    readAbort.current = null
    setBusy(true)
    onBusyChange(true)
    setError('')
    try {
      const body: Record<string, unknown> = {
        state: stateToken,
        interaction: interaction.id,
        inputs: values,
      }
      if (captcha !== null && captcha !== undefined) body.captcha = captcha
      await submitLoginInteraction(body, gatewayBase)
      setCaptcha(null)
      setCaptchaGeneration(v => v + 1)
    } catch (err) {
      setError(err instanceof Error ? formatLoginError(t(err.message), t) : t('提交失败，请重试'))
      setCaptcha(null)
      setCaptchaGeneration(v => v + 1)
    } finally {
      submitting.current = false
      setBusy(false)
      onBusyChange(false)
      void refresh()
    }
  }

  const handleSubmitCallback = async () => {
    if (gatewayMismatch || !stateToken || !callbackText.trim() || busy) return
    const run = generation.current
    const stillCurrent = () => alive.current && generation.current === run
    if (!stillCurrent()) return
    setBusy(true)
    onBusyChange(true)
    try {
      const res = await submitDynamicCallback(stateToken, callbackText.trim(), gatewayBase)
      if (!stillCurrent()) return
      setError('')
      if (res.retryable === true) {
        store.toast(res.hint ? formatLoginError(t(res.hint), t) : t('回调未被接受，请重新复制本次登录的完整回调地址'), 'danger')
        setCallbackText('')
      } else if (typeof res.nextUrl === 'string' && /^https?:\/\//i.test(res.nextUrl)) {
        setNextAuthUrl(res.nextUrl)
        setCallbackText('')
        store.toast(t('还需继续授权，请打开下一步授权页，完成后回填新的完整回调地址。'), 'info')
      } else if (callbackSaved(res)) {
        onSaved(stateToken)
      } else if (res.accepted) {
        store.toast(t('回调已提交，正在完成验证…'), 'success')
        setCallbackText('')
      }
    } catch (err) {
      if (!stillCurrent()) return
      const message = err instanceof Error ? formatLoginError(t(err.message), t) : t('回调提交失败')
      store.toast(message, 'danger')
    } finally {
      if (stillCurrent()) setBusy(false)
      if (alive.current) onBusyChange(false)
    }
  }

  /**
   * 通用 App 内登录：打开宿主返回的授权页，交给原生 WebView 容器拦截回调 / 抓取
   * 声明域内 Cookie，然后回到同一条 /api/session/login/callback。
   * 不按插件写协议：回调目标来自 loopbackTargets + authUrl 的 redirect_uri，
   * Cookie 型流程只回传 allowedHosts 范围内的 Cookie。
   */
  const handleInAppLogin = async (initialUrl: string) => {
    if (gatewayMismatch || !stateToken || !initialUrl || inAppBusy) return
    const run = generation.current
    const stillCurrent = () => alive.current && generation.current === run
    setInAppBusy(true)
    onBusyChange(true)
    setError('')
    try {
      let currentUrl = initialUrl
      for (let round = 0; round < 5; round++) {
        if (gatewayBase && apiBase() !== gatewayBase) throw new Error('当前已切换到其他网关，请返回原网关继续本次登录')
        const cookieMode = round === 0 && captureCookies
        const targets = extractCallbackTargets(currentUrl, flow.loopbackTargets || [])
        const res = await openInAppAuth({
          url: currentUrl,
          allowedHosts: flow.allowedHosts || [],
          callbackTargets: targets,
          captureCookies: cookieMode,
          captureCallback: !cookieMode,
        })
        if (!stillCurrent()) return
        let callbackPayload = ''
        if (cookieMode || res.kind === 'cookie') {
          callbackPayload =
            buildCookieHeader(res.cookies || [], flow.allowedHosts || []) || String(res.cookie || '').trim()
          if (!callbackPayload) {
            throw new Error('没有读取到登录凭据，请在页面内完成登录后再点「完成登录」')
          }
        } else {
          callbackPayload = String(res.url || '').trim()
          if (!callbackPayload) throw new Error('登录窗口未返回回调地址')
        }
        const submitted = await submitDynamicCallback(stateToken, callbackPayload, gatewayBase)
        if (!stillCurrent()) return
        if (submitted.retryable === true) {
          store.toast(
            submitted.hint
              ? formatLoginError(t(submitted.hint), t)
              : t('回调未被接受，请重新在 App 内完成登录'),
            'danger',
          )
          return
        }
        if (typeof submitted.nextUrl === 'string' && /^https?:\/\//i.test(submitted.nextUrl)) {
          store.toast(t('还需继续授权，请在 App 内继续完成下一步登录。'), 'info')
          currentUrl = submitted.nextUrl
          continue
        }
        if (callbackSaved(submitted)) {
          onSaved(stateToken)
          return
        }
        if (submitted.accepted) {
          store.toast(t('授权已提交，正在完成账号验证…'), 'success')
        }
        return
      }
      store.toast(t('授权步骤过多，请重新发起登录'), 'danger')
    } catch (err) {
      if (!stillCurrent()) return
      const raw = err instanceof Error ? err.message : t('App 内登录失败')
      if (raw && raw !== '已取消登录') {
        setError(formatLoginError(t(raw), t))
      }
    } finally {
      if (alive.current) {
        setInAppBusy(false)
        onBusyChange(false)
      }
      if (stillCurrent()) void refresh()
    }
  }

  /**
   * A2A-MOBILE-AUTH-PLUGIN-FIX：手机 WebView 打开插件声明的官方登录页，只捕获声明的
   * Cookie / localStorage，并把结构化结果交回同一 flow 的 callback 换票保存账号。
   */
  const handleMobileWebAuth = async () => {
    if (gatewayMismatch || !stateToken || !mobileAuth || inAppBusy) return
    const run = generation.current
    const stillCurrent = () => alive.current && generation.current === run
    setInAppBusy(true)
    onBusyChange(true)
    setError('')
    try {
      const captured = await openMobileWebAuth(flow, method)
      if (!captured || !stillCurrent()) return
      const submitted = await submitDynamicCallback(stateToken, captured.payload, gatewayBase)
      if (!stillCurrent()) return
      if (submitted.retryable === true) {
        setError(submitted.hint ? formatLoginError(t(submitted.hint), t) : t('回调未被接受，请完成手机登录后重试'))
        return
      }
      if (callbackSaved(submitted)) {
        onSaved(stateToken)
        return
      }
      if (submitted.accepted) store.toast(t('授权已提交，正在完成账号验证…'), 'success')
    } catch (err) {
      if (!stillCurrent()) return
      const raw = err instanceof Error ? err.message : t('手机登录失败')
      if (raw && raw !== '已取消登录') setError(formatLoginError(t(raw), t))
    } finally {
      if (alive.current) setInAppBusy(false)
      if (alive.current) onBusyChange(false)
      if (stillCurrent()) void refresh()
    }
  }

  const genericInteraction = interaction && interaction.type !== 'managed' ? interaction : null
  const authLink = nextAuthUrl || flow.authUrl || flow.url || ''
  const showManualCallback = Boolean(!isManaged && !isMobileWebAuth && !captureCookies && (authLink || flow.manualCallback))
  const codeInput = flow.callbackInput === 'code'
  const qrSrc = genericInteraction?.qr ? resolveLoginQrSrc(genericInteraction.qr) : ''
  const needsSubmit = Boolean(genericInteraction && (!genericInteraction.qr || genericInteraction.fields.length > 0 || genericInteraction.captcha))

  return (
    <CommonCard>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <div style={{ fontSize: 14, fontWeight: 700 }}>
          {interaction?.title || (showManualCallback ? t('完成浏览器授权') : t('继续完成登录'))}
        </div>
        <button type='button' className='fc-btn is-sm is-tonal' disabled={busy} onClick={onCancel}>
          {t('取消登录')}
        </button>
      </div>

      {gatewayMismatch ? (
        <div className='fc-inner-block' style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ fontSize: 12.5, color: 'var(--fc-danger)' }}>当前已切换到其他网关。本次登录任务属于 {gatewayBase}，为避免账号保存到错误网关，已暂停提交。</div>
          <button type='button' className='fc-btn is-tonal is-sm is-pill' onClick={restoreOriginalGateway}>返回原网关</button>
        </div>
      ) : null}

      {isManaged && interaction ? (
        <MobileManagedStep
          gatewayBase={gatewayBase}
          step={interaction}
          stateToken={stateToken}
          onBusyChange={onBusyChange}
          onRefresh={refresh}
        />
      ) : genericInteraction ? (
        <>
          {genericInteraction.message ? (
            <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)', lineHeight: 1.5, whiteSpace: 'pre-wrap' }}>
              {genericInteraction.message}
            </div>
          ) : null}

          {qrSrc ? (
            <div style={{ display: 'flex', justifyContent: 'center', padding: '8px 0' }}>
              <img
                src={qrSrc}
                alt={genericInteraction.title}
                referrerPolicy='no-referrer'
                style={{ width: 216, height: 216, borderRadius: 12, background: '#fff', objectFit: 'contain', padding: 6 }}
              />
            </div>
          ) : null}

          {genericInteraction.fields.map(field => {
            const val = values[field.key] || ''
            const pickedLabel = field.options.find(opt => opt.value === val)?.label || t('请选择')
            return (
              <div key={field.key} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--fc-text-secondary)' }}>
                  {field.label}
                </span>
                {field.type === 'select' ? (
                  <>
                    <PickerTrigger
                      valueLabel={val ? pickedLabel : undefined}
                      placeholder={t('请选择')}
                      disabled={busy}
                      onClick={() => setSelectOpen(field.key)}
                      ariaLabel={field.label}
                    />
                    <PickerSheet
                      open={selectOpen === field.key}
                      title={field.label}
                      searchable={field.options.length > 8}
                      options={field.options.map(opt => ({ value: opt.value, label: opt.label }))}
                      value={val}
                      onSelect={next => setValues(prev => ({ ...prev, [field.key]: next }))}
                      onClose={() => setSelectOpen('')}
                    />
                  </>
                ) : (
                  <input
                    type={field.secret ? 'password' : 'text'}
                    autoComplete='off'
                    className='fc-input'
                    disabled={busy}
                    value={val}
                    onChange={e => {
                      const next = e.currentTarget.value
                      setValues(prev => ({ ...prev, [field.key]: next }))
                    }}
                  />
                )}
              </div>
            )
          })}

          {genericInteraction.captcha ? (
            isAliyunConfig(genericInteraction.captcha) ? (
              <MobileAliyunCaptcha
                key={`${genericInteraction.id}:${captchaGeneration}`}
                config={genericInteraction.captcha}
                disabled={busy}
                onChange={setCaptcha}
              />
            ) : isAlicom4Config(genericInteraction.captcha) ? (
              <MobileAlicom4Captcha
                key={`${genericInteraction.id}:${captchaGeneration}`}
                config={genericInteraction.captcha}
                disabled={busy}
                onChange={setCaptcha}
              />
            ) : (
              <MobileGeetestCaptcha
                key={`${genericInteraction.id}:${genericInteraction.captcha.challenge}:${captchaGeneration}`}
                config={genericInteraction.captcha}
                disabled={busy}
                onChange={setCaptcha}
              />
            )
          ) : null}

          {error ? <div style={{ fontSize: 12.5, color: 'var(--fc-danger)' }}>{error}</div> : null}

          {needsSubmit ? (
            <button
              type='button'
              className='fc-btn is-primary'
              style={{ width: '100%' }}
              disabled={busy || Boolean(genericInteraction.captcha && !captcha)}
              onClick={() => void handleSubmitStep()}
            >
              {t('继续')}
            </button>
          ) : null}
        </>
      ) : (
        <>
          {flow.instructions ? (
            <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)', lineHeight: 1.5 }}>
              {flow.instructions}
            </div>
          ) : null}

          {isMobileWebAuth ? (
            <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)', lineHeight: 1.5 }}>
              {t('请在 App 内打开官方登录页完成账号登录；登录成功后会自动回调并添加账号。')}
            </div>
          ) : null}

          {inAppAvailable && authLink && captureCookies && !mobileAuth ? (
            <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)', lineHeight: 1.5 }}>
              {t('请在 App 内登录页完成登录，然后点下方「我已完成登录」提交本次登录凭据。')}
            </div>
          ) : null}

          {authLink && !isMobileWebAuth ? (
            <div className='fc-inner-block' style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <input
                type='text'
                readOnly
                value={authLink}
                className='fc-input fc-mono'
                aria-label={t('授权链接')}
                style={{ whiteSpace: 'nowrap', overflowX: 'auto' }}
                onFocus={event => event.currentTarget.select()}
              />
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 8 }}>
                {inAppAvailable ? (
                  <button
                    type='button'
                    className='fc-btn is-primary is-sm is-pill'
                    disabled={inAppBusy || busy}
                    onClick={() => void handleInAppLogin(authLink)}
                  >
                    {inAppBusy ? t('正在等待登录页…') : t('在 App 内登录')}
                  </button>
                ) : null}
                {!captureCookies ? (
                  <>
                    <button
                      type='button'
                      className='fc-btn is-tonal is-sm is-pill'
                      disabled={inAppBusy || busy}
                      onClick={() => void openExternalUrl(authLink)}
                    >
                      {t('打开浏览器')}
                    </button>
                    <button
                      type='button'
                      className='fc-btn is-primary is-sm is-pill'
                      disabled={inAppBusy || busy}
                      onClick={async () => {
                        await copyText(authLink)
                        store.toast(t('已复制授权链接'), 'success')
                      }}
                    >
                      {t('复制链接')}
                    </button>
                  </>
                ) : null}
              </div>
            </div>
          ) : null}

          {isMobileWebAuth ? (
            <button
              type='button'
              className='fc-btn is-primary'
              style={{ width: '100%' }}
              disabled={inAppBusy || busy}
              onClick={() => void handleMobileWebAuth()}
            >
              {inAppBusy ? t('正在等待手机登录页完成…') : t('打开官方登录页登录')}
            </button>
          ) : null}

          {showManualCallback ? (
            <>
              <input
                type={codeInput ? 'password' : 'text'}
                className='fc-input'
                value={callbackText}
                onChange={e => setCallbackText(e.currentTarget.value)}
                placeholder={codeInput
                  ? t('粘贴页面显示的授权码或令牌…')
                  : t('粘贴授权完成后的回调链接或验证码…')}
              />
              <button
                type='button'
                className='fc-btn is-primary'
                style={{ width: '100%' }}
                disabled={!callbackText.trim() || busy}
                onClick={() => void handleSubmitCallback()}
              >
                {codeInput ? t('提交授权码完成登录') : t('提交回调完成登录')}
              </button>
            </>
          ) : (
            <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)' }}>
              {!statusMsg && t('正在等待登录授权结果…')}
            </div>
          )}
        </>
      )}

      {error && !genericInteraction ? (
        <div style={{ fontSize: 12.5, color: 'var(--fc-danger)' }}>{error}</div>
      ) : null}
      {statusMsg ? (
        <div style={{ fontSize: 12.5, color: 'var(--fc-danger)' }}>{statusMsg}</div>
      ) : null}
    </CommonCard>
  )
}
