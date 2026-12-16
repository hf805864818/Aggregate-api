import { useEffect, useMemo, useRef, useState } from 'react'
import {
  fetchAccount,
  revealAccountCredentials,
  updateAccountPatch,
  type Account,
} from '../core/api'
import {
  apiKeyClearPatch,
  apiKeyPatch,
  balanceFieldConfigured,
  balanceQueryClearPatch,
  balanceQueryConfigured,
  balanceQueryDraftOf,
  balanceQueryPatchDirty,
  balanceSpecOf,
  balanceTokenClearPatch,
  balanceTokenPatch,
  balanceQueryPatchFor,
  buildRevealConfirmRequest,
  canRevealCredentials,
  isCustomAccountProvider,
  noAuthPatch,
  normalizeRevealFields,
  normalizeZcodePlan,
  readBalanceQueryChanges,
  revealErrorKind,
  revealProbeRequest,
  supportsPlanChannel,
  ZCODE_PLAN_CODING,
  ZCODE_PLAN_START,
  type BalanceFieldKey,
  type BalanceScheme,
  type BalanceSchemeSpec,
  type RevealedCredentialField,
  zcodePlanPatch,
} from '../core/account-credentials'
import { ApiError } from '../core/client'
import { copyText } from '../core/format'
import { t } from '../core/i18n'
import { apiBase } from '../core/servers'
import { store } from '../core/store'
import { CommonCard, CommonSwitch, SegmentedControl, TonalChip } from '../ui/components'
import { ConfirmDialog } from '../ui/confirm-dialog'
import { InsecureHttpNotice } from '../ui/security-notice'

type BalanceFieldText = {
  label: string
  placeholder: string
  hint?: string
}

type BalanceSchemeText = {
  label: string
  endpoint: string
  note: string
  fields: Partial<Record<BalanceFieldKey, BalanceFieldText>>
}

/** 与桌面端 `ui-islands/balance-query.tsx` 同一套方案说明（文案键复用已有译文）。 */
const BALANCE_SCHEME_TEXT: Record<BalanceScheme, BalanceSchemeText> = {
  sub2api: {
    label: 'Sub2API',
    endpoint: '{base}/v1/usage',
    note: t('用这条账号的 API Key 查询，不需要额外配置。'),
    fields: {},
  },
  new_api: {
    label: 'NewAPI',
    endpoint: '{base}/api/user/self + /api/status',
    note: t('用 NewAPI 站点的个人访问令牌查询账户余额（不是这条账号的上游 API Key）。令牌在站点的「个人设置」里生成，只有旧版 / 定制站点才需要额外填用户 ID。'),
    fields: {
      accessToken: {
        label: t('NewAPI 个人访问令牌'),
        placeholder: t('在 NewAPI 站点「个人设置」里生成的访问令牌'),
        hint: t('必填；留空 = 不修改，清除用右边的按钮'),
      },
      userId: {
        label: t('NewAPI 用户 ID'),
        placeholder: t('旧版 / 定制站点才需要，新版可留空'),
        hint: t('可留空：新版请求头只认令牌；旧版会把用户 ID 放进 New-Api-User 头'),
      },
    },
  },
  deepseek: {
    label: 'DeepSeek',
    endpoint: '{base}/user/balance',
    note: t('用这条账号的 API Key 查询，不需要额外配置。'),
    fields: {},
  },
  opencode: {
    label: 'OpenCode Go',
    endpoint: '{base}/v1/usage',
    note: t('用这条账号的 API Key 查询订阅用量，不需要额外配置；读数展开成 5 小时 / 每周 / 每月三个窗口。'),
    fields: {},
  },
  sensenova: {
    label: t('商汤日日新'),
    endpoint: 'platform.sensenova.cn 控制台',
    note: t('用商汤日日新控制台的账号密码查询（与推理用的 API Key 不是同一套）。网关会自动换取登录票并缓存，过期后自动重登，不需要手动维护。'),
    fields: {
      username: {
        label: t('账号'),
        placeholder: t('商汤日日新控制台的登录账号'),
        hint: t('必填'),
      },
      password: {
        label: t('密码'),
        placeholder: t('商汤日日新控制台的登录密码'),
        hint: t('留空 = 不修改，清除用右边的按钮'),
      },
    },
  },
  zhipu: {
    label: t('智谱'),
    endpoint: 'bigmodel.cn 控制台',
    note: t('用 bigmodel.cn 控制台的访问令牌查询账户余额（人民币元）。令牌是登录后浏览器 Cookie `bigmodel_token_production` 的值：开发者工具 → 应用（Application）→ Cookie 里复制。'),
    fields: {
      token: {
        label: t('访问令牌'),
        placeholder: t('bigmodel_token_production 的值'),
        hint: t('必填；留空 = 不修改，清除用右边的按钮'),
      },
    },
  },
  zhipu_coding: {
    label: t('智谱 Coding'),
    endpoint: 'open.bigmodel.cn/api/monitor/usage/quota/limit',
    note: t('用这条账号的 API Key 查询 Coding 套餐余量，不需要额外配置；读数展开成套餐 Token 与 MCP 工具窗口，并接入限制器。'),
    fields: {},
  },
  zhipu_zai: {
    label: t('智谱（z.ai 国际）'),
    endpoint: 'api.z.ai 控制台',
    note: t('用这条账号的 API Key 生成签名后查询账户余额（美元），不需要额外配置。要求 API Key 是 z.ai 的「id.secret」形态（控制台生成的 Key 就是）。'),
    fields: {},
  },
  zhipu_zai_coding: {
    label: t('智谱 Coding（z.ai 国际）'),
    endpoint: 'api.z.ai/api/monitor/usage/quota/limit',
    note: t('用这条账号的 API Key 查询 z.ai Coding 套餐余量，不需要额外配置；读数展开成套餐 Token 与 MCP 工具窗口，并接入限制器。'),
    fields: {},
  },
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function revealErrorText(error: unknown): string {
  const status = error instanceof ApiError ? error.status : 0
  const message = errorText(error)
  switch (revealErrorKind(status, message)) {
    case 'password':
      return t('面板密码错误')
    case 'forbidden':
      return t('没有权限查看凭证')
    case 'not_found':
      return t('账号不存在')
    default:
      return message
  }
}

type PendingConfirm = {
  title: string
  message: string
  confirmLabel: string
  danger?: boolean
  action: () => Promise<void>
}

function AccountCredentialRevealSection({
  accountId,
  supported,
}: {
  accountId: string
  supported: boolean
}) {
  const [fields, setFields] = useState<RevealedCredentialField[] | null>(null)
  const [visibleKeys, setVisibleKeys] = useState<Record<string, boolean>>({})
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [requiresPassword, setRequiresPassword] = useState(false)
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const revealRootRef = useRef<HTMLDivElement | null>(null)
  const autoClearTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const clipboardTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  // 仅在本次确实复制过明文后才清剪贴板，避免误清用户之后复制的其他内容。
  const clipboardDirty = useRef(false)

  const clearClipboard = () => {
    if (!clipboardDirty.current) return
    clipboardDirty.current = false
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function') {
        void navigator.clipboard.writeText('').catch(() => {})
      }
    } catch {
      /* 剪贴板不可用时忽略 */
    }
  }

  const clearRevealed = () => {
    setFields(null)
    setVisibleKeys({})
    setPassword('')
    setError('')
    setConfirmOpen(false)
    if (autoClearTimer.current) {
      clearTimeout(autoClearTimer.current)
      autoClearTimer.current = null
    }
    if (clipboardTimer.current) {
      clearTimeout(clipboardTimer.current)
      clipboardTimer.current = null
    }
    clearClipboard()
  }

  useEffect(() => {
    clearRevealed()
  }, [accountId])

  useEffect(() => {
    if (fields === null) return
    const resetTimer = () => {
      if (autoClearTimer.current) clearTimeout(autoClearTimer.current)
      autoClearTimer.current = setTimeout(() => clearRevealed(), 45_000)
    }
    resetTimer()
    const onVisibility = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') clearRevealed()
    }
    const onBlur = () => clearRevealed()
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('blur', onBlur)
    const node = revealRootRef.current
    node?.addEventListener('pointerdown', resetTimer)
    node?.addEventListener('keydown', resetTimer)
    node?.addEventListener('touchstart', resetTimer)
    return () => {
      if (autoClearTimer.current) {
        clearTimeout(autoClearTimer.current)
        autoClearTimer.current = null
      }
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('blur', onBlur)
      node?.removeEventListener('pointerdown', resetTimer)
      node?.removeEventListener('keydown', resetTimer)
      node?.removeEventListener('touchstart', resetTimer)
    }
  }, [fields !== null])

  useEffect(
    () => () => {
      if (autoClearTimer.current) {
        clearTimeout(autoClearTimer.current)
        autoClearTimer.current = null
      }
      if (clipboardTimer.current) {
        clearTimeout(clipboardTimer.current)
        clipboardTimer.current = null
      }
      clearClipboard()
    },
    [],
  )

  async function openConfirm(): Promise<void> {
    if (busy) return
    setBusy(true)
    setError('')
    setPassword('')
    try {
      const probe = await revealAccountCredentials(accountId, revealProbeRequest())
      setRequiresPassword(probe?.requiresPassword === true)
      setConfirmOpen(true)
    } catch (cause) {
      const message = revealErrorText(cause)
      setError(message)
      store.toast(t('操作失败：{error}', { error: message }), 'danger')
    } finally {
      setBusy(false)
    }
  }

  async function submitReveal(event?: { preventDefault(): void }): Promise<void> {
    if (event) event.preventDefault()
    if (busy) return
    const built = buildRevealConfirmRequest(requiresPassword, password)
    if (!built.ok) {
      setError(t('请输入面板密码'))
      return
    }
    setBusy(true)
    setError('')
    try {
      const result = await revealAccountCredentials(accountId, built.request)
      setFields(normalizeRevealFields(result?.fields))
      setVisibleKeys({})
      setPassword('')
      setConfirmOpen(false)
    } catch (cause) {
      setError(revealErrorText(cause))
    } finally {
      setBusy(false)
    }
  }

  async function handleCopy(field: RevealedCredentialField): Promise<void> {
    const ok = await copyText(field.value)
    if (!ok) {
      store.toast(t('复制失败，请手动选中复制'), 'danger')
      return
    }
    clipboardDirty.current = true
    const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : undefined
    if (clipboard && typeof clipboard.writeText === 'function') {
      if (clipboardTimer.current) clearTimeout(clipboardTimer.current)
      clipboardTimer.current = setTimeout(() => {
        clipboardTimer.current = null
        clearClipboard()
      }, 45_000)
      store.toast(
        t('已复制 {label}，45 秒后自动清空剪贴板', { label: t(field.label) }),
        'success',
      )
    } else {
      store.toast(t('已复制 {label}，用完请及时清空剪贴板', { label: t(field.label) }), 'success')
    }
  }

  if (!supported) {
    return (
      <div className='fc-inner-block' style={{ fontSize: 12, color: 'var(--fc-text-secondary)', lineHeight: 1.5 }}>
        {t('该账号类型不支持查看凭证')}
      </div>
    )
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      {fields === null ? (
        <div className='fc-inner-block' style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div>
            <div style={{ fontSize: 13, fontWeight: 700 }}>{t('已存储的账号凭证')}</div>
            <div style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)', marginTop: 3, lineHeight: 1.45 }}>
              {t('查看或复制明文凭证前需要二次确认，关闭弹窗后自动清空。')}
            </div>
          </div>
          {confirmOpen ? (
            <form onSubmit={event => void submitReveal(event)} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ fontSize: 13, fontWeight: 700 }}>{t('确认查看账号凭证')}</div>
              {requiresPassword ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <InsecureHttpNotice base={apiBase()} />
                  <label htmlFor='mobile-reveal-password' style={{ fontSize: 12, fontWeight: 600, color: 'var(--fc-text-secondary)' }}>
                    {t('面板登录密码')}
                  </label>
                  <input
                    id='mobile-reveal-password'
                    type='password'
                    className='fc-input'
                    autoComplete='current-password'
                    placeholder={t('请输入面板密码以确认')}
                    value={password}
                    disabled={busy}
                    onChange={event => {
                      setPassword(event.target.value)
                      if (error) setError('')
                    }}
                  />
                </div>
              ) : (
                <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', lineHeight: 1.5 }}>
                  {t('即将解密并临时展示该账号的明文凭证，请确认周围环境安全。关闭窗口后会自动清空。')}
                </div>
              )}
              {error ? (
                <div style={{ fontSize: 12, color: 'var(--fc-danger)', lineHeight: 1.45 }}>{error}</div>
              ) : null}
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type='button'
                  className='fc-btn is-sm'
                  style={{ flex: 1 }}
                  disabled={busy}
                  onClick={() => {
                    setConfirmOpen(false)
                    setPassword('')
                    setError('')
                  }}
                >
                  {t('取消')}
                </button>
                <button type='submit' className='fc-btn is-primary is-sm' style={{ flex: 1 }} disabled={busy}>
                  {busy ? t('验证中…') : t('确认查看')}
                </button>
              </div>
            </form>
          ) : (
            <>
              <button
                type='button'
                className='fc-btn is-tonal is-sm'
                disabled={busy}
                onClick={() => void openConfirm()}
              >
                {busy ? t('正在检查…') : t('查看 / 复制凭证')}
              </button>
              {error ? (
                <div style={{ fontSize: 12, color: 'var(--fc-danger)', lineHeight: 1.45 }}>{error}</div>
              ) : null}
            </>
          )}
        </div>
      ) : (
        <div ref={revealRootRef} className='fc-inner-block' style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
            <div style={{ fontSize: 13, fontWeight: 700 }}>{t('已存储的账号凭证')}</div>
            <button type='button' className='fc-btn is-sm' onClick={clearRevealed}>
              {t('隐藏并清空')}
            </button>
          </div>
          {fields.length === 0 ? (
            <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>
              {t('当前账号没有可查看的已存储凭证。')}
            </div>
          ) : (
            fields.map(field => {
              const shown = visibleKeys[field.key] === true
              return (
                <div key={field.key} style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--fc-text-secondary)' }}>
                    {t(field.label)}
                  </div>
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    <input
                      type={shown ? 'text' : 'password'}
                      className='fc-input fc-mono'
                      style={{ flex: 1, minWidth: 0 }}
                      value={field.value}
                      readOnly
                      spellCheck={false}
                      autoComplete='off'
                    />
                    <button
                      type='button'
                      className='fc-btn is-sm'
                      onClick={() =>
                        setVisibleKeys(prev => ({ ...prev, [field.key]: !prev[field.key] }))
                      }
                    >
                      {shown ? t('隐藏') : t('显示')}
                    </button>
                    <button
                      type='button'
                      className='fc-btn is-sm is-tonal'
                      onClick={() => void handleCopy(field)}
                    >
                      {t('复制')}
                    </button>
                  </div>
                </div>
              )
            })
          )}
        </div>
      )}
    </div>
  )
}

export function MobileAccountCredentials({
  account,
  onAccountUpdated,
}: {
  account: Account
  onAccountUpdated: (next: Account) => void
}) {
  const [open, setOpen] = useState(true)
  const [apiKeyInput, setApiKeyInput] = useState('')
  const [apiKeyVisible, setApiKeyVisible] = useState(false)
  const [balanceTokenInput, setBalanceTokenInput] = useState('')
  const [balanceTokenVisible, setBalanceTokenVisible] = useState(false)
  const [balanceDraft, setBalanceDraft] = useState(() => balanceQueryDraftOf(account.balanceQuery))
  const [balanceVisible, setBalanceVisible] = useState<Record<string, boolean>>({})
  const [busy, setBusy] = useState('')
  const [confirm, setConfirm] = useState<PendingConfirm | null>(null)
  const [confirmBusy, setConfirmBusy] = useState(false)

  const provider = String(account.provider || '')
  const isCustom = isCustomAccountProvider(provider)
  const isCatpaw = provider === 'catpaw'
  const planSupported = supportsPlanChannel(provider)
  const revealSupported = canRevealCredentials(account)
  const hasApiKey = account.hasApiKey === true
  const noAuth = account.noAuth === true
  const hasBalanceToken = account.hasBalanceToken === true
  const balanceQuery = account.balanceQuery
  const balanceScheme = balanceSpecOf(balanceQuery?.scheme)
  const balanceSchemeText = balanceQuery?.scheme
    ? (BALANCE_SCHEME_TEXT as Record<string, BalanceSchemeText | undefined>)[balanceQuery.scheme] ?? null
    : null
  const balanceConfigured = balanceQueryConfigured(balanceQuery)
  const currentPlan = normalizeZcodePlan(account.zcodePlan)

  useEffect(() => {
    setApiKeyInput('')
    setApiKeyVisible(false)
    setBalanceTokenInput('')
    setBalanceTokenVisible(false)
    setBalanceVisible({})
    setConfirm(null)
    setBusy('')
  }, [account.id])

  useEffect(() => {
    setBalanceDraft(balanceQueryDraftOf(account.balanceQuery))
  }, [account.id, balanceQuery?.scheme, balanceQuery?.userId, balanceQuery?.username])

  const balanceDirty = useMemo(
    () => balanceQueryPatchDirty(balanceQuery, balanceQuery?.scheme, balanceDraft),
    [balanceQuery, balanceDraft],
  )

  async function writePatch(
    key: string,
    patch: Record<string, unknown>,
    successToast: string,
    onSuccess?: (saved?: Account) => void,
  ): Promise<boolean> {
    if (busy) return false
    setBusy(key)
    try {
      const result = await updateAccountPatch(account.id, patch)
      let saved = result?.account
      if (!saved) {
        saved = (await fetchAccount(account.id).catch(() => null)) || undefined
      }
      if (saved) {
        onAccountUpdated(saved)
        onSuccess?.(saved)
      } else {
        onSuccess?.()
      }
      store.toast(successToast, 'success')
      void store.refresh(true)
      return true
    } catch (error) {
      store.toast(t('操作失败：{error}', { error: errorText(error) }), 'danger')
      return false
    } finally {
      setBusy('')
    }
  }

  function requestConfirm(config: PendingConfirm): void {
    if (busy || confirmBusy) return
    setConfirm(config)
  }

  async function confirmPending(): Promise<void> {
    if (!confirm || confirmBusy) return
    const action = confirm.action
    setConfirmBusy(true)
    try {
      await action()
    } finally {
      setConfirmBusy(false)
      setConfirm(null)
    }
  }

  function confirmSaveApiKey(): void {
    const patch = apiKeyPatch(apiKeyInput)
    if (!patch) return
    requestConfirm({
      title: t('保存新的 API Key？'),
      message: t('旧密钥将被替换，保存后立即生效；原密钥不会回显。'),
      confirmLabel: t('保存 API Key'),
      action: async () => {
        await writePatch('apiKey', patch, t('✅ 已保存 API Key'), () => {
          setApiKeyInput('')
          setApiKeyVisible(false)
        })
      },
    })
  }

  function confirmClearApiKey(): void {
    requestConfirm({
      title: t('清除已存 API Key？'),
      message: t('确认后立即生效，不受底部保存按钮控制。没有凭证且未开启「无需鉴权」时，此账号将被转发跳过。'),
      confirmLabel: t('清除'),
      danger: true,
      action: async () => {
        await writePatch('apiKey', apiKeyClearPatch(), t('✅ 已清除 API Key（该账号现在没有凭证，转发会被跳过）'), () => {
          setApiKeyInput('')
          setApiKeyVisible(false)
        })
      },
    })
  }

  function confirmToggleNoAuth(next: boolean): void {
    if (next) {
      requestConfirm({
        title: t('开启无需鉴权？'),
        message: t('保存后将移除密钥，转发与拉取模型都不发送鉴权头。请确认上游确实无需凭证。'),
        confirmLabel: t('确认'),
        action: async () => {
          await writePatch('noAuth', noAuthPatch(true), t('✅ 已开启无需鉴权'), () => {
            setApiKeyInput('')
            setApiKeyVisible(false)
          })
        },
      })
      return
    }
    requestConfirm({
      title: t('关闭无需鉴权？'),
      message: t('关闭后需要填写 API Key，否则转发时会跳过此账号。'),
      confirmLabel: t('确认'),
      action: async () => {
        await writePatch('noAuth', noAuthPatch(false), t('✅ 已关闭无需鉴权'))
      },
    })
  }

  function confirmSaveBalanceToken(): void {
    const patch = balanceTokenPatch(balanceTokenInput)
    if (!patch) return
    requestConfirm({
      title: t('保存余额查询凭证？'),
      message: t('保存后立即生效，原余额查询凭证会被替换。'),
      confirmLabel: t('保存'),
      action: async () => {
        await writePatch('balanceToken', patch, t('✅ 已保存余额查询凭证'), () => {
          setBalanceTokenInput('')
          setBalanceTokenVisible(false)
        })
      },
    })
  }

  function confirmClearBalanceToken(): void {
    requestConfirm({
      title: t('清除余额查询凭证？'),
      message: t('确认后立即生效，不受底部保存按钮控制。通常可继续复用转发用的登录凭证。'),
      confirmLabel: t('清除'),
      danger: true,
      action: async () => {
        await writePatch('balanceToken', balanceTokenClearPatch(), t('✅ 已清除余额查询凭证'), () => {
          setBalanceTokenInput('')
          setBalanceTokenVisible(false)
        })
      },
    })
  }

  function confirmSaveBalanceQuery(): void {
    const patch: Record<string, string> | null = readBalanceQueryChanges(balanceQuery?.scheme, balanceDraft)
    if (!patch || !balanceDirty) return
    const payload = balanceQueryPatchFor(patch)
    requestConfirm({
      title: t('保存查询凭证？'),
      message: t('确认后立即生效；密字段留空表示不修改。'),
      confirmLabel: t('保存查询凭证'),
      action: async () => {
        await writePatch('balanceQuery', payload, t('✅ 已保存查询凭证'), saved => {
          if (saved?.balanceQuery) setBalanceDraft(balanceQueryDraftOf(saved.balanceQuery))
        })
      },
    })
  }

  function confirmClearBalanceQueryField(key: BalanceFieldKey, label: string): void {
    requestConfirm({
      title: t('清除查询凭证？'),
      message: t('确认后立即生效，余额查询可能显示「未配置」。取消账号设置不会恢复已清除的凭证。'),
      confirmLabel: t('清除已配置的 {label}', { label }),
      danger: true,
      action: async () => {
        await writePatch('balanceQuery', balanceQueryClearPatch(key), t('✅ 已清除查询凭证'), saved => {
          if (saved?.balanceQuery) {
            setBalanceDraft(balanceQueryDraftOf(saved.balanceQuery))
          } else {
            setBalanceDraft(prev => ({ ...prev, [key]: '' }))
          }
        })
      },
    })
  }

  function confirmSwitchPlan(next: typeof ZCODE_PLAN_CODING | typeof ZCODE_PLAN_START): void {
    if (next === currentPlan) return
    requestConfirm({
      title: t('切换套餐通道？'),
      message: t('确认后立即生效，请求将改走所选通道对应的上游端点。'),
      confirmLabel: t('确认切换'),
      action: async () => {
        await writePatch('zcodePlan', zcodePlanPatch(next), t('✅ 已切换套餐通道'))
      },
    })
  }

  const title = isCustom ? t('凭证设置') : t('凭证与套餐')
  const busyAny = Boolean(busy)

  return (
    <CommonCard>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: 13.5, fontWeight: 700 }}>{title}</div>
          <div style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)', marginTop: 2 }}>
            {t('管理当前账号的凭证与可用套餐。')}
          </div>
        </div>
        <button
          type='button'
          className='fc-btn is-sm is-tonal'
          onClick={() => setOpen(value => !value)}
        >
          {open ? t('收起') : t('展开')}
        </button>
      </div>

      {open ? (
        <>
          <AccountCredentialRevealSection accountId={account.id} supported={revealSupported} />

          {isCustom ? (
            <div className='fc-inner-block' style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <div style={{ fontSize: 13, fontWeight: 700 }}>{t('账号凭证')}</div>
                <TonalChip tone={noAuth || apiKeyInput.trim() ? 'primary' : hasApiKey ? 'success' : 'warning'}>
                  {noAuth
                    ? t('无需鉴权')
                    : apiKeyInput.trim()
                      ? t('新密钥待保存')
                      : hasApiKey
                        ? t('已配置')
                        : t('未配置凭证')}
                </TonalChip>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                <div>
                  <div style={{ fontSize: 12.5, fontWeight: 600 }}>{t('无需鉴权')}</div>
                  <div style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)', marginTop: 2 }}>
                    {t('本地服务或无需凭证的上游')}
                  </div>
                </div>
                <CommonSwitch
                  checked={noAuth}
                  disabled={busyAny || confirmBusy}
                  onChange={next => confirmToggleNoAuth(next)}
                />
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--fc-text-secondary)' }}>
                    {t('鉴权方式')} · API Key
                  </span>
                  {hasApiKey && !noAuth ? (
                    <button
                      type='button'
                      className='fc-btn is-sm'
                      disabled={busyAny || confirmBusy}
                      onClick={confirmClearApiKey}
                    >
                      {t('清除已存密钥')}
                    </button>
                  ) : null}
                </div>
                <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <input
                    type={apiKeyVisible && !noAuth ? 'text' : 'password'}
                    className='fc-input fc-mono'
                    style={{ flex: 1, minWidth: 0 }}
                    autoComplete='new-password'
                    spellCheck={false}
                    disabled={noAuth || busyAny || confirmBusy}
                    placeholder={hasApiKey
                      ? t('留空保留当前密钥，输入新密钥以替换')
                      : 'sk-…'}
                    value={apiKeyInput}
                    onChange={event => setApiKeyInput(event.target.value)}
                  />
                  <button
                    type='button'
                    className='fc-btn is-sm'
                    disabled={noAuth || busyAny || confirmBusy}
                    onClick={() => setApiKeyVisible(value => !value)}
                  >
                    {apiKeyVisible ? t('隐藏') : t('显示')}
                  </button>
                </div>
                <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.45 }}>
                  {t('原密钥不会回显；更换密钥不会改变账号 ID。')}
                </div>
                {noAuth ? (
                  <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.45 }}>
                    {t('保存后将移除密钥，转发与拉取模型都不发送鉴权头。请确认上游确实无需凭证。')}
                  </div>
                ) : !hasApiKey && !apiKeyInput.trim() ? (
                  <div style={{ fontSize: 11.5, color: 'var(--fc-warning)', lineHeight: 1.45 }}>
                    {t('当前没有凭证，转发时会跳过此账号。请填写密钥或选择「无需鉴权」。')}
                  </div>
                ) : null}
                <button
                  type='button'
                  className='fc-btn is-primary is-sm'
                  disabled={!apiKeyInput.trim() || noAuth || busyAny || confirmBusy}
                  onClick={confirmSaveApiKey}
                >
                  {busy === 'apiKey' ? t('保存中…') : t('保存 API Key')}
                </button>
              </div>
            </div>
          ) : null}

          {isCatpaw ? (
            <div className='fc-inner-block' style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <div style={{ fontSize: 13, fontWeight: 700 }}>{t('余额查询凭证')}</div>
                <TonalChip tone={hasBalanceToken ? 'success' : 'neutral'}>
                  {hasBalanceToken ? t('已配置') : t('未配置')}
                </TonalChip>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--fc-text-secondary)' }}>
                  {t('余额查询凭证')}
                </span>
                {hasBalanceToken ? (
                  <button
                    type='button'
                    className='fc-btn is-sm'
                    disabled={busyAny || confirmBusy}
                    onClick={confirmClearBalanceToken}
                  >
                    {t('清除')}
                  </button>
                ) : null}
              </div>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <input
                  type={balanceTokenVisible ? 'text' : 'password'}
                  className='fc-input fc-mono'
                  style={{ flex: 1, minWidth: 0 }}
                  autoComplete='new-password'
                  spellCheck={false}
                  disabled={busyAny || confirmBusy}
                  placeholder={hasBalanceToken ? t('已配置，留空则不修改') : t('一般不用填')}
                  value={balanceTokenInput}
                  onChange={event => setBalanceTokenInput(event.target.value)}
                />
                <button
                  type='button'
                  className='fc-btn is-sm'
                  disabled={busyAny || confirmBusy}
                  onClick={() => setBalanceTokenVisible(value => !value)}
                >
                  {balanceTokenVisible ? t('隐藏') : t('显示')}
                </button>
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.45 }}>
                {t('积分查询已复用转发用的登录凭证，这里通常留空即可。只有旧版本填过、或从旧代理导入过凭证时才有值')}
              </div>
              <button
                type='button'
                className='fc-btn is-primary is-sm'
                disabled={!balanceTokenInput.trim() || busyAny || confirmBusy}
                onClick={confirmSaveBalanceToken}
              >
                {busy === 'balanceToken' ? t('保存中…') : t('保存')}
              </button>
            </div>
          ) : null}

          {isCustom && balanceQuery && balanceScheme && balanceSchemeText ? (
            <div className='fc-inner-block' style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                <div style={{ fontSize: 13, fontWeight: 700 }}>{t('查询凭证')}</div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <TonalChip>{balanceSchemeText.label}</TonalChip>
                  <TonalChip tone={balanceConfigured ? 'success' : 'warning'}>
                    {balanceConfigured ? t('已配置') : t('未配置')}
                  </TonalChip>
                </div>
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)', lineHeight: 1.5 }}>
                {t('余额查询方案：{label}', { label: balanceSchemeText.label })}
                {' '}
                <code className='fc-mono' style={{ fontSize: 11 }}>{balanceSchemeText.endpoint}</code>
                {' — '}
                {balanceSchemeText.note}
              </div>
              {balanceScheme.fields.map(field => {
                const text = balanceSchemeText.fields[field.key]
                if (!text) return null
                const configured = balanceFieldConfigured(balanceQuery, field)
                return (
                  <div key={field.key} style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--fc-text-secondary)' }}>
                          {text.label}
                        </span>
                        {field.secret ? (
                          <TonalChip tone={configured ? 'success' : 'neutral'}>
                            {configured ? t('已配置') : t('未配置')}
                          </TonalChip>
                        ) : null}
                      </div>
                      {field.secret && configured ? (
                        <button
                          type='button'
                          className='fc-btn is-sm'
                          disabled={busyAny || confirmBusy}
                          onClick={() => confirmClearBalanceQueryField(field.key, text.label)}
                        >
                          {t('清除')}
                        </button>
                      ) : null}
                    </div>
                    <input
                      type={field.secret && !balanceVisible[field.key] ? 'password' : 'text'}
                      className='fc-input fc-mono'
                      autoComplete={field.secret ? 'new-password' : 'off'}
                      spellCheck={false}
                      disabled={busyAny || confirmBusy}
                      placeholder={field.secret && configured ? t('已配置，留空则不修改') : text.placeholder}
                      value={balanceDraft[field.key] || ''}
                      onChange={event => {
                        const next = event.target.value
                        setBalanceDraft(prev => ({ ...prev, [field.key]: next }))
                      }}
                    />
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                      {text.hint ? (
                        <span style={{ fontSize: 11, color: 'var(--fc-text-tertiary)', lineHeight: 1.4 }}>
                          {text.hint}
                        </span>
                      ) : <span />}
                      {field.secret ? (
                        <button
                          type='button'
                          className='fc-btn is-sm is-tonal'
                          disabled={busyAny || confirmBusy}
                          onClick={() =>
                            setBalanceVisible(prev => ({ ...prev, [field.key]: !prev[field.key] }))
                          }
                        >
                          {balanceVisible[field.key] ? t('隐藏') : t('显示')}
                        </button>
                      ) : null}
                    </div>
                  </div>
                )
              })}
              {!balanceConfigured ? (
                <div style={{ fontSize: 11.5, color: 'var(--fc-warning)', lineHeight: 1.45 }}>
                  {t('查询凭证还没配齐：填好后余额列才有读数，在此之前会显示「未配置」。')}
                </div>
              ) : null}
              {balanceScheme.fields.length > 0 ? (
                <button
                  type='button'
                  className='fc-btn is-primary is-sm'
                  disabled={!balanceDirty || busyAny || confirmBusy}
                  onClick={confirmSaveBalanceQuery}
                >
                  {busy === 'balanceQuery' ? t('保存中…') : t('保存查询凭证')}
                </button>
              ) : null}
            </div>
          ) : null}

          {planSupported ? (
            <div className='fc-inner-block' style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <div style={{ fontSize: 13, fontWeight: 700 }}>{t('使用套餐')}</div>
                <TonalChip>
                  {currentPlan === ZCODE_PLAN_START
                    ? t('套餐池（Start Plan）')
                    : t('编码套餐（Coding Plan）')}
                </TonalChip>
              </div>
              <SegmentedControl
                inCard
                options={[
                  { id: ZCODE_PLAN_CODING, label: t('编码套餐（Coding Plan）') },
                  { id: ZCODE_PLAN_START, label: t('套餐池（Start Plan）') },
                ]}
                value={currentPlan}
                onChange={next => confirmSwitchPlan(next)}
              />
              <div style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)', lineHeight: 1.5 }}>
                {currentPlan === ZCODE_PLAN_START
                  ? t('套餐池（Start Plan）— 走 zcode.z.ai 端点，消耗 ZCode 套餐池的额度（新用户体验额度 / 活动领取）')
                  : t('编码套餐（Coding Plan）— 走开放平台端点，消耗开放平台的额度（订阅套餐 / 资源包 / 充值余额）')}
              </div>
              {currentPlan === ZCODE_PLAN_START && account.canClaim !== true ? (
                <div style={{ fontSize: 11.5, color: 'var(--fc-danger)', lineHeight: 1.45 }}>
                  {t('该账号没有套餐登录态（jwt），套餐池通道会失败：请重新登录该账号')}
                </div>
              ) : null}
              {currentPlan === ZCODE_PLAN_START ? (
                <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.45 }}>
                  {t('需要人机验证时，可在下方「人机验证令牌池」中开始验证。')}
                </div>
              ) : null}
            </div>
          ) : null}
        </>
      ) : null}

      {confirm ? (
        <ConfirmDialog
        title={confirm?.title || ''}
        message={confirm?.message || ''}
        confirmLabel={confirm?.confirmLabel || t('确认')}
        danger={confirm?.danger}
        busy={confirmBusy || busyAny}
        onCancel={() => {
          if (!confirmBusy && !busyAny) setConfirm(null)
        }}
        onConfirm={() => void confirmPending()}
        />
      ) : null}
    </CommonCard>
  )
}
