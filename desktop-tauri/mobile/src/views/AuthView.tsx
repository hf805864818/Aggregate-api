import { useEffect, useRef, useState } from 'react'
import {
  authenticate,
  exchangeOauthTicket,
  fetchPanelStatus,
  pollOauthLoginState,
  solveCaptcha,
  startOauthLoginUrl,
} from '../core/auth'
import { probe, storeApiKey, url } from '../core/client'
import { markSetupPending, openModePicker } from '../core/onboarding'
import { apiBase, baseLabel, isPackaged, normalizeBase, normalizeEntryPath, openExternalUrl, parseServerInput, serverIdentity } from '../core/servers'
import { hasStoredCredential as localStorageHasCredential } from '../core/client'
import { t } from '../core/i18n'
import { resumePendingLocalProfile } from '../core/local-profile-flow'
import { store, useStore } from '../core/store'
import { CommonCard, DashboardCard, ListGroup, ListItem, TonalChip } from '../ui/components'
import { GlyphIcon } from '../ui/icons'
import { InsecureHttpNotice } from '../ui/security-notice'
import { useReloadSoon } from '../ui/useReloadSoon'

function TurnstileFrame({
  endpointUrl,
  resetKey,
  onToken,
  onState,
}: {
  endpointUrl: string
  resetKey: number
  onToken: (token: string | null) => void
  onState: (next: 'solving' | 'ready' | 'failed') => void
}) {
  const hostRef = useRef<HTMLDivElement>(null)
  const cbRef = useRef({ onToken, onState })
  cbRef.current = { onToken, onState }
  const [retry, setRetry] = useState(0)
  const [err, setErr] = useState('')

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    let alive = true
    let connected = false
    const frame = document.createElement('iframe')
    const channel = new MessageChannel()
    const tokenChannel = Array.from(crypto.getRandomValues(new Uint8Array(16)), b =>
      b.toString(16).padStart(2, '0'),
    ).join('')
    const endpoint = new URL(endpointUrl, window.location.href)
    endpoint.searchParams.set('channel', tokenChannel)

    setErr('')
    cbRef.current.onToken(null)
    cbRef.current.onState('solving')

    const timer = setTimeout(() => {
      if (!alive) return
      setErr('Turnstile 人机验证加载超时')
      cbRef.current.onState('failed')
    }, 90000)

    channel.port1.onmessage = ev => {
      if (!alive || !ev.data || typeof ev.data !== 'object') return
      const data = ev.data as { state?: string; token?: string; height?: number }
      if (data.state === 'size' && typeof data.height === 'number') {
        frame.style.height = `${Math.min(480, Math.max(65, data.height))}px`
      } else if (data.state === 'verified' && data.token) {
        clearTimeout(timer)
        setErr('')
        cbRef.current.onToken(data.token)
        cbRef.current.onState('ready')
      } else if (data.state === 'error') {
        clearTimeout(timer)
        setErr('Turnstile 验证失败，请点击重试')
        cbRef.current.onToken(null)
        cbRef.current.onState('failed')
      }
    }

    frame.title = 'Turnstile Verification'
    frame.style.cssText = 'display:block;width:100%;height:65px;border:0;background:transparent'
    frame.src = endpoint.href
    frame.referrerPolicy = 'no-referrer'
    frame.onload = () => {
      if (!alive || connected) return
      connected = true
      frame.contentWindow?.postMessage(
        {
          type: 'agent2api-turnstile-connect',
          channel: tokenChannel,
          language: document.documentElement.lang || 'zh-CN',
          theme: document.documentElement.dataset.theme || 'system',
        },
        endpoint.origin,
        [channel.port2],
      )
    }
    frame.onerror = () => {
      if (!alive) return
      clearTimeout(timer)
      setErr('无法加载 Turnstile 组件')
      cbRef.current.onState('failed')
    }

    host.appendChild(frame)
    return () => {
      alive = false
      clearTimeout(timer)
      channel.port1.close()
      channel.port2.close()
      frame.remove()
    }
  }, [endpointUrl, resetKey, retry])

  return (
    <div className='fc-inner-block' style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div ref={hostRef} />
      {err ? (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <span style={{ fontSize: 12, color: 'var(--fc-danger)' }}>{err}</span>
          <button
            type='button'
            className='fc-btn is-tonal is-sm is-pill'
            onClick={() => setRetry(v => v + 1)}
          >
            重试
          </button>
        </div>
      ) : null}
    </div>
  )
}

export function ServerSetupView() {
  const [name, setName] = useState('')
  const [address, setAddress] = useState('')
  const [entryPath, setEntryPath] = useState('')
  const [busy, setBusy] = useState(false)

  /**
   * 退出地址表单，回到「本机 / 网关服务器」二选一。
   *
   * 这一页是门禁里的死角：`setupPending` 一旦置位、又没有服务器，App 只会渲染它；
   * 以前没有返回按钮，Android 返回键也没接，用户误点一次「用网关服务器」就出不来。
   * 取消要同时清掉 `setupPending` 并硬打开首装页 —— 只清一个会掉回主界面或又弹回本页。
   */
  const cancel = () => {
    markSetupPending(false)
    openModePicker()
  }

  const handleConnect = async () => {
    const parsed = parseServerInput(address, entryPath)
    if (!parsed) {
      store.toast('请输入合法的网关 IP 或域名', 'danger')
      return
    }
    setBusy(true)
    try {
      const check = await probe(parsed.base)
      store.upsertServer({ name: name.trim(), base: parsed.base, entryPath: parsed.entryPath || undefined }, true)
      // 地址已经交出结果：清掉「待填」中间态，否则 App 的门禁会继续把这一页顶在最前面。
      markSetupPending(false)
      if (check.ok) {
        store.toast(`已连接网关 (${check.latencyMs ?? 1} ms)`, 'success')
      } else {
        store.toast('已保存地址，请确认网关已启动', 'info')
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className='fc-app-shell'>
      <div
        className='fc-scroll-body no-dock'
        style={{
          paddingTop: 'calc(var(--fc-safe-top) + 24px)',
        }}
      >
        <div style={{ margin: 'auto 0', width: '100%' }}>
          <div style={{ display: 'flex', justifyContent: 'flex-start', marginBottom: 12 }}>
            <button type='button' className='fc-btn is-sm is-pill' disabled={busy} onClick={cancel}>
              <GlyphIcon name='arrow-left' size={14} />
              <span>{t('返回')}</span>
            </button>
          </div>
          <DashboardCard
            icon='server'
            title='连接到 Agent2API 网关'
            subtitle='输入运行在电脑或服务器上的网关地址即可开始管理'
          >
            <input
              type='text'
              className='fc-input'
              value={name}
              onChange={e => setName(e.target.value)}
              placeholder='服务器名称（选填，如 我的电脑）'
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
              placeholder='安全入口（选填，如启用登录安全入口则填写）'
              autoCapitalize='off'
              autoCorrect='off'
            />
            <InsecureHttpNotice base={address} />

            <button
              type='button'
              className='fc-btn is-primary'
              disabled={!address.trim() || busy}
              onClick={handleConnect}
            >
              <GlyphIcon name='bolt' size={16} />
              <span>{busy ? '正在连接网关…' : '立即连接'}</span>
            </button>
          </DashboardCard>
        </div>
      </div>
    </div>
  )
}

/**
 * 登录 / 首次建号页。
 *
 * 两种进入方式共用这一份 UI：
 *   · `authLost` 非空 —— 凭证失守后的拦截，仍给一条「返回」：iOS 没有系统返回键，
 *     不给退路就只剩「登录或杀进程」；
 *   · 设置页「登录管理面板」—— 用户主动补登管理员会话，可取消（`onClose`）。
 * 不要为第二种另写表单：账号 / 密码 / 验证码 / 第三方登录四条链路都在这一个组件里。
 */
export function AuthGateView({
  mode,
  onClose,
  closeLabel,
}: {
  mode: 'login' | 'key'
  onClose?: () => void
  /** 左上角那枚按钮的文案：主动补登用「关闭」，401 拦截用「返回」。 */
  closeLabel?: string
}) {
  const { server, packaged } = useStore()
  const { reloadStuck, reload } = useReloadSoon()
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [setup, setSetup] = useState(false)
  const [statusKnown, setStatusKnown] = useState(false)
  const [provider, setProvider] = useState<'altcha' | 'turnstile'>('altcha')
  const [turnstileReset, setTurnstileReset] = useState(0)
  const [captchaState, setCaptchaState] = useState<
    'idle' | 'solving' | 'ready' | 'off' | 'failed' | 'blocked'
  >('idle')
  const [captcha, setCaptcha] = useState<string | null>(null)
  const [progress, setProgress] = useState(0)
  const [busy, setBusy] = useState(false)
  const [oauthGoogle, setOauthGoogle] = useState(false)
  const [oauthGithub, setOauthGithub] = useState(false)
  const [oauthOidc, setOauthOidc] = useState(false)
  const [oauthOidcName, setOauthOidcName] = useState('')
  const [oauthBusy, setOauthBusy] = useState<'google' | 'github' | 'oidc' | null>(null)
  const [error, setError] = useState('')
  const genRef = useRef(0)
  const statusKnownRef = useRef(false)
  const expiryRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const prepareCaptcha = async (options?: { preserveError?: boolean }) => {
    const mine = ++genRef.current
    const id = serverIdentity()
    clearTimeout(expiryRef.current)
    setCaptchaState('solving')
    setCaptcha(null)
    setProgress(0)
    if (!options?.preserveError) setError('')
    try {
      const status = await fetchPanelStatus()
      if (genRef.current !== mine || serverIdentity() !== id) return
      if (typeof status.registered !== 'boolean') {
        throw new Error('无法读取登录验证设置，请刷新重试')
      }
      setSetup(!status.registered)
      statusKnownRef.current = true
      setStatusKnown(true)
      setOauthGoogle(status.oauth?.google === true)
      setOauthGithub(status.oauth?.github === true)
      setOauthOidc(status.oauth?.oidc === true)
      setOauthOidcName(typeof status.oauth?.oidcName === 'string' ? status.oauth.oidcName : '')
      if (status.captchaError) {
        throw new Error(status.captchaError)
      }
      if (status.captchaEnabled === false) {
        setCaptchaState('off')
        return
      }
      if (status.captchaProvider === 'turnstile') {
        setProvider('turnstile')
        setTurnstileReset(v => v + 1)
        /**
         * 手机壳里 Turnstile 走不通 —— 不是网速问题，是两道硬门：
         *
         *   1. 服务端 `config/captcha.rs` 的 `validate()` 要求 Turnstile 配一份
         *      主机名白名单，而 iOS / Android WebView 的 origin 是
         *      `capacitor://localhost`（Android 是 `https://localhost`）—— 它既
         *      不是宿主的真实域名，也不该被列进允许清单；
         *   2. Cloudflare 侧按「渲染 Turnstile 的页面的 hostname」校验，
         *      同样认不出 `capacitor://localhost`。
         *
         * 所以这里不渲染 `TurnstileFrame`，直接把状态置成 `blocked` 并给出
         * 「手机上仅支持 ALTCHA」的说明。**不要**把它当成 failed：失败意味着
         * 「再试一次可能行」，这里重试多少次都一样，只会让人一直转圈。
         * 提交按钮因为 `captchaState !== 'ready'` 自动保持禁用，不会发出一次
         * 注定被网关拒掉的登录。
         */
        if (packaged) {
          setCaptchaState('blocked')
          return
        }
        return
      }
      if (status.captchaProvider && status.captchaProvider !== 'altcha') {
        throw new Error('无法读取登录验证设置，请刷新重试')
      }
      setProvider('altcha')
      const token = await solveCaptcha(r => {
        if (genRef.current === mine) setProgress(r)
      })
      if (genRef.current !== mine || serverIdentity() !== id) return
      setCaptcha(token)
      setCaptchaState(token ? 'ready' : 'off')
      if (token) {
        expiryRef.current = setTimeout(() => {
          void prepareCaptcha({ preserveError: true })
        }, 9.5 * 60 * 1000)
      }
    } catch (err) {
      if (genRef.current !== mine || serverIdentity() !== id) return
      setCaptchaState('failed')
      setError(err instanceof Error ? err.message : '无法连接网关获取验证状态')
    }
  }

  useEffect(() => {
    setBusy(false)
    statusKnownRef.current = false
    setStatusKnown(false)
    if (mode === 'key') {
      setError('')
      return
    }
    void prepareCaptcha()
    const onReconnected = () => {
      if (!statusKnownRef.current) void prepareCaptcha()
    }
    window.addEventListener('wb:mobile-reconnected', onReconnected)
    return () => {
      genRef.current += 1
      clearTimeout(expiryRef.current)
      window.removeEventListener('wb:mobile-reconnected', onReconnected)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, server?.base, server?.entryPath])

  /**
   * 登录成功后的收尾（密码登录与第三方登录共用）。
   *
   * 特殊路径：首装向导里选「本机」时，建档要管理面板会话（`POST /api/profiles`
   * 无会话必 401），所以向导只把「待续跑」记进 store 就把人送来这里。登录成功后
   * 在这里把 `createProfile(kind=local) → activateProfile → connectToGateway` 补完，
   * 用户不用回向导再点一次，也不会出现「向导重挂、形态重置、档案仍为空」的循环。
   *
   * 续跑失败时同样清掉待续跑状态并退出登录页：此时会话已在，回向导重试不会被 401
   * 打断；留着状态反而会在下一次登录时被意外续上。
   */
  const finishLogin = async () => {
    const pending = store.getState().pendingLocalProfile
    if (!pending) {
      store.setAuthLost(null)
      // 主动打开的那一路（设置页「登录管理面板」）登完就退回原页面；强制拦截那一路
      // 本来就没人设 authPrompt，这里是个空操作。
      store.closeAuth()
      store.toast('登录成功', 'success')
      await store.refresh(true)
      return
    }
    await store.refresh(true)
    try {
      const outcome = await resumePendingLocalProfile()
      store.setAuthLost(null)
      // 续跑成功后关掉登录覆盖层：这一步以前漏了，`authPrompt` 会一直盖在
      // 向导 / 主界面上，用户停在登录页以为没生效（重载被 WebView 吞掉时尤其明显）。
      store.closeAuth()
      store.toast(t('已连接到该网关，正在重新加载'), 'success')
      if (outcome?.kind === 'switched') reload()
    } catch (err) {
      store.clearPendingLocalProfile()
      store.setAuthLost(null)
      store.toast(err instanceof Error ? err.message : String(err), 'danger')
    }
  }

  const handleSubmit = async () => {
    if (mode === 'key') {
      if (!apiKey.trim()) return
      storeApiKey(apiKey.trim())
      store.setAuthLost(null)
      store.closeAuth()
      await store.refresh(true)
      return
    }
    if (!username.trim() || !password || busy) return
    const id = serverIdentity()
    setBusy(true)
    setError('')
    const res = await authenticate({
      mode: setup ? 'setup' : 'login',
      username: username.trim(),
      password,
      captcha,
    })
    if (serverIdentity() !== id) return
    if ('error' in res) {
      setBusy(false)
      setError(res.error)
      void prepareCaptcha({ preserveError: true })
      return
    }
    if (!packaged) { window.location.reload(); return }
    clearTimeout(expiryRef.current)
    if (store.getState().pendingLocalProfile) {
      // 续跑期间保持 busy：登录按钮不能再点第二次（会重复建档 / 重复激活）。
      try {
        await finishLogin()
      } finally {
        setBusy(false)
      }
      return
    }
    setBusy(false)
    await finishLogin()
  }

  const handleOauthLogin = async (oauthProvider: 'google' | 'github' | 'oidc') => {
    if (busy || oauthBusy) return
    setError('')
    if (!isPackaged()) {
      window.location.href = `/api/panel/oauth/start?provider=${encodeURIComponent(oauthProvider)}&origin=${encodeURIComponent(window.location.origin)}&next=%2Fm`
      return
    }
    setOauthBusy(oauthProvider)
    try {
      const origin = apiBase()
      const { state, authorizeUrl } = await startOauthLoginUrl(oauthProvider, origin)
      void openExternalUrl(authorizeUrl)
      const startedAt = Date.now()
      while (Date.now() - startedAt < 180_000) {
        await new Promise(resolve => setTimeout(resolve, 1200))
        const res = await pollOauthLoginState(state)
        if (res.status === 'pending') continue
        if (res.status === 'done' && res.ticket) {
          const auth = await exchangeOauthTicket(res.ticket)
          if ('error' in auth) {
            setError(auth.error)
            return
          }
          // 与密码登录共用同一段收尾：有待续跑的本机接入就接着建档，否则只关登录页。
          await finishLogin()
          return
        }
        setError(res.error || '第三方登录失败')
        return
      }
      setError('第三方登录超时，请重试')
    } catch (err) {
      setError(err instanceof Error ? err.message : '无法发起第三方登录')
    } finally {
      setOauthBusy(null)
    }
  }

  return (
    <div className='fc-app-shell'>
      <div
        className='fc-scroll-body no-dock'
        style={{
          paddingTop: 'calc(var(--fc-safe-top) + 20px)',
        }}
      >
        {onClose ? (
          <div style={{ display: 'flex', justifyContent: 'flex-start' }}>
            <button type='button' className='fc-btn is-sm is-pill' onClick={onClose}>
              <GlyphIcon name='arrow-left' size={14} />
              <span>{closeLabel || t('关闭')}</span>
            </button>
          </div>
        ) : null}
        <ListGroup>
          <ListItem
            icon='server'
            title={server?.name || baseLabel(server?.base || '') || '当前服务器'}
            subtitle={
              server?.entryPath
                ? `${server.base}/${normalizeEntryPath(server.entryPath)}`
                : server?.base || ''
            }
            trailing={<TonalChip tone='primary'>切换</TonalChip>}
            chevron={packaged}
            onClick={() => packaged && store.openSheet({ kind: 'servers' })}
          />
        </ListGroup>

        <DashboardCard
          icon='shield'
          title={
            mode === 'key'
              ? '输入网关 API Key'
              : setup
                ? '首次创建管理员账号'
                : '登录网关管理面板'
          }
          subtitle={
            mode === 'key'
              ? '使用一把已启用的网关 API Key 验证身份'
              : setup
                ? '设置管理员账号与密码以保护管理面板'
                : '请输入当前网关的管理员账号与密码'
          }
        >
          {mode === 'key' ? (
            <input
              type='password'
              className='fc-input fc-mono'
              value={apiKey}
              onChange={e => setApiKey(e.target.value)}
              placeholder='sk-...'
            />
          ) : (
            <>
              <input
                type='text'
                className='fc-input'
                value={username}
                onChange={e => setUsername(e.target.value)}
                placeholder='管理员账号'
                autoCapitalize='off'
                autoCorrect='off'
              />
              <input
                type='password'
                className='fc-input'
                value={password}
                onChange={e => setPassword(e.target.value)}
                placeholder={setup ? '设置密码（至少 8 位）' : '管理员密码'}
              />

              {captchaState !== 'off' ? (
                captchaState === 'blocked' ? (
                  <div
                    className='fc-inner-block'
                    style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12.5 }}
                  >
                    <span style={{ color: 'var(--fc-text-secondary)', fontWeight: 600 }}>
                      {t('手机上仅支持 ALTCHA')}
                    </span>
                    <span style={{ color: 'var(--fc-text-tertiary)' }}>
                      {t(
                        '当前网关开启了 Cloudflare Turnstile，手机 App 里无法完成校验。请联系管理员改用 ALTCHA，或在电脑浏览器里登录。',
                      )}
                    </span>
                  </div>
                ) : provider === 'turnstile' ? (
                  <TurnstileFrame
                    endpointUrl={
                      normalizeEntryPath(server?.entryPath)
                        ? `${url('/api/panel/turnstile')}?entry=${encodeURIComponent(normalizeEntryPath(server?.entryPath))}`
                        : url('/api/panel/turnstile')
                    }
                    resetKey={turnstileReset}
                    onToken={setCaptcha}
                    onState={setCaptchaState}
                  />
                ) : (
                  <div
                    className='fc-inner-block'
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 10,
                      fontSize: 12.5,
                    }}
                  >
                    <span style={{ color: 'var(--fc-text-secondary)', fontWeight: 600 }}>
                      {captchaState === 'solving'
                        ? `安全校验准备中 (${Math.round(progress * 100)}%)…`
                        : captchaState === 'ready'
                          ? '安全校验已就绪'
                          : '安全校验获取失败'}
                    </span>
                    {captchaState === 'failed' ? (
                      <button
                        type='button'
                        className='fc-btn is-tonal is-sm is-pill'
                        onClick={() => void prepareCaptcha()}
                      >
                        重试
                      </button>
                    ) : captchaState === 'ready' ? (
                      <TonalChip tone='success'>已就绪</TonalChip>
                    ) : null}
                  </div>
                )
              ) : null}
            </>
          )}

          {error ? (
            <CommonCard>
              <div style={{ fontSize: 12.5, color: 'var(--fc-danger)', fontWeight: 600 }}>
                {error}
              </div>
            </CommonCard>
          ) : null}

          {reloadStuck ? (
            <div style={{ fontSize: 12.5, color: 'var(--fc-warning)' }}>
              {t('页面没能自动重新加载，请手动刷新。')}
            </div>
          ) : null}

          <button
            type='button'
            className='fc-btn is-primary'
            disabled={
              busy ||
              Boolean(oauthBusy) ||
              (mode === 'key'
                ? !apiKey.trim()
                : !statusKnown ||
                  !username.trim() ||
                  !password ||
                  (captchaState !== 'ready' && captchaState !== 'off'))
            }
            onClick={handleSubmit}
          >
            {busy ? '正在验证…' : mode === 'key' ? '确认并继续' : setup ? '创建并登录' : '登录'}
          </button>

          {mode === 'login' && !setup && (oauthGoogle || oauthGithub || oauthOidc) ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingTop: 4 }}>
              <div style={{ textAlign: 'center', fontSize: 12, color: 'var(--fc-text-tertiary)' }}>
                或使用第三方账号登录
              </div>
              {oauthGoogle ? (
                <button
                  type='button'
                  className='fc-btn'
                  disabled={busy || oauthBusy !== null}
                  onClick={() => void handleOauthLogin('google')}
                >
                  {oauthBusy === 'google' ? '等待 Google 授权…' : '使用 Google 账号登录'}
                </button>
              ) : null}
              {oauthGithub ? (
                <button
                  type='button'
                  className='fc-btn'
                  disabled={busy || oauthBusy !== null}
                  onClick={() => void handleOauthLogin('github')}
                >
                  {oauthBusy === 'github' ? '等待 GitHub 授权…' : '使用 GitHub 账号登录'}
                </button>
              ) : null}
              {oauthOidc ? (
                <button
                  type='button'
                  className='fc-btn'
                  disabled={busy || oauthBusy !== null}
                  onClick={() => void handleOauthLogin('oidc')}
                >
                  {oauthBusy === 'oidc'
                    ? '等待 OIDC 授权…'
                    : oauthOidcName && oauthOidcName !== 'OIDC'
                      ? `使用 ${oauthOidcName} 登录`
                      : '使用 OIDC 账号登录'}
                </button>
              ) : null}
            </div>
          ) : null}
        </DashboardCard>
      </div>
    </div>
  )
}
