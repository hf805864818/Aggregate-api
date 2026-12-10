import { useState } from 'react'
import { ApiError, readApiKey, storeApiKey } from '../core/client'
import { t } from '../core/i18n'
import { connectToGateway } from '../core/profile-connect'
import { activateProfile, createProfile, type ProfileKind } from '../core/profiles'
import { store, useStore } from '../core/store'
import { DashboardCard, SegmentedControl } from '../ui/components'
import { GlyphIcon } from '../ui/icons'
import { useReloadSoon } from '../ui/useReloadSoon'

/**
 * 首装向导（S2 双形态的入口）。
 *
 * ── 三个选项 ─────────────────────────────────────────────────
 *   gateway  用网关服务器：地址 + Key 都必填。创建后**串起五件事**：
 *            地址落库 → Key 落盘 → 建档 → 设为当前（服务端记录）→ 连接到这个网关
 *            （客户端地址表），然后整页重载。
 *   local    用本机：**占位、不可提交**。内嵌网关（native crate）还没实现，
 *            选它就是「提示已切换、其实什么都没发生」。保留选项是为了让用户
 *            看得到 S5 的位置，而不是把这条路藏起来。
 *   later    稍后再说：创建本机档案但**不激活** —— 留空档案而不是什么都不建，
 *            让「当前没有接入方式」成为可枚举状态（主界面顶部提示条），
 *            而不是每次冷启动都再弹一次整页向导。
 *
 * ── 为什么 Key 必须比建档先落盘 ────────────────────────────────
 * `storeApiKey()` 写的是「**当前服务器**」那一格（`agent2api.webKey.<id>`），
 * 而建档 / 激活这两条请求本身就走 `buildHeaders()` —— 它们带的是**当时已有**的
 * 凭据。首装时本机没有任何凭据，先建档就是 401 `panel_login_required`：用户填了
 * Key 却被要求「先登录」。所以顺序必须是
 *
 *     upsertServer({name, base})  →  storeApiKey(key)  →  createProfile  →  activateProfile
 *
 * 且 `upsertServer` 与 `storeApiKey` 之间**不能有 await**：`upsertServer` 会顺手
 * 触发一次会话刷新（`void store.refresh(true)`），那次刷新在同一个 tick 的微任务里
 * 读 header，Key 必须已经在那里了。
 *
 * ── 失败怎么收 ────────────────────────────────────────────────
 *   Key 没写进本机（localStorage 不可用）→ 回滚刚建的地址，报错；
 *   Key 写进去了、建档失败            → **保留 Key**，重试不用重填；
 *   401 panel_login_required        → 没凭据 / Key 不被认可：提示用管理员账号登录，
 *                                      并把人送到登录页；
 *   403 含「受限」                    → 受限 Key 没有管理权限，改接入方式这条路走不通；
 *   其他 403                         → 需要管理员会话。
 * 后端把拒绝原因放在 `error` 字段（如「受限 API Key 不能访问管理接口」），client 的
 * ApiError 已经把它抬成 message，这里只做**归类**，不改写原文。
 */

type WizardMode = 'gateway' | 'local' | 'later'

const MODE_OPTIONS: ReadonlyArray<{ id: WizardMode; label: string }> = [
  { id: 'gateway', label: '用网关服务器' },
  { id: 'local', label: '本机（尚未支持）' },
  { id: 'later', label: '稍后再说' },
]

/**
 * 401 会把人送去登录页（整页换成 AuthGateView），向导随之卸载。
 * 登录完回到向导时不该让用户重填地址和 Key —— 存一份内存草稿，
 * 只在本次会话有效，不落盘（Key 本身由 `storeApiKey` 另行保管）。
 */
const draft = { label: '', address: '', key: '' }

type Failure = { text: string; canLogin: boolean }

/** 把异常收成一句可展示的话 + 是否需要「去登录」这条路。 */
function classifyFailure(error: unknown): Failure {
  const status = error instanceof ApiError ? error.status : 0
  const type = error instanceof ApiError ? error.type : ''
  const detail = error instanceof Error ? error.message.trim() : String(error ?? '').trim()
  if (status === 401 && type === 'panel_login_required') {
    return { text: t('请用管理员账号登录'), canLogin: true }
  }
  if (status === 401) {
    // 走到这里说明 Key 被服务端明确否掉（invalid_api_key），不是「没带凭据」。
    return { text: t('网关没有接受这把 Key，请检查 Key 是否正确'), canLogin: false }
  }
  if (status === 403) {
    if (detail.includes('受限')) {
      return { text: t('这把 Key 是受限 Key，不能改接入方式'), canLogin: true }
    }
    return { text: t('需要管理员会话才能修改接入方式，请用管理员账号登录'), canLogin: true }
  }
  return { text: detail || t('创建接入方式失败，请稍后重试'), canLogin: false }
}

/** Key 已经写好、但建档/激活失败：原样归类，另外说清「不用重填」。 */
function keepKeyFailure(error: unknown): Failure {
  const base = classifyFailure(error)
  return { text: `${base.text}（${t('Key 已保存到本机，重试即可，不用重新填写')}）`, canLogin: base.canLogin }
}

export function ProfileOnboardingView() {
  const { profiles } = useStore()
  const { reloadStuck, reload } = useReloadSoon()
  const [mode, setMode] = useState<WizardMode>('gateway')
  const [label, setLabel] = useState(draft.label)
  const [address, setAddress] = useState(draft.address)
  const [key, setKey] = useState(draft.key)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<Failure | null>(null)

  const canCancel = profiles.length > 0
  const gateway = mode === 'gateway'
  const localDisabled = mode === 'local'

  const rememberDraft = (next: { label?: string; address?: string; key?: string }) => {
    if (next.label !== undefined) {
      draft.label = next.label
      setLabel(next.label)
    }
    if (next.address !== undefined) {
      draft.address = next.address
      setAddress(next.address)
    }
    if (next.key !== undefined) {
      draft.key = next.key
      setKey(next.key)
    }
  }

  const goLogin = () => {
    // 整页切到 AuthGateView(mode='login')：这是项目里唯一现成的登录入口。
    store.setAuthLost('login')
  }

  /**
   * 收口一个失败：展示文案；401 这类「本机没凭据」的情况直接送登录页
   * （只有 401 才跳，403 是权限/角色问题，跳过去也解决不了，给个「去登录」就够了）。
   */
  const failWith = (failure: Failure, error: unknown) => {
    setFailure(failure)
    if (failure.canLogin && error instanceof ApiError && error.status === 401) goLogin()
    setBusy(false)
  }

  const handleSubmit = async () => {
    if (busy || localDisabled) return
    setFailure(null)
    // 从提示条回到向导时档案已经存在，「稍后再说」只是放弃这次选择 ——
    // 再建一份本机档案只会多出一条永远不会被激活的噪音记录。
    if (mode === 'later' && canCancel) {
      store.closeProfileWizard()
      return
    }
    if (gateway) {
      if (!address.trim()) {
        setFailure({ text: t('请填写网关地址'), canLogin: false })
        return
      }
      if (!key.trim()) {
        setFailure({ text: t('请填写网关 Key'), canLogin: false })
        return
      }
    }
    const kind: ProfileKind = gateway ? 'gateway' : 'local'
    const trimmedKey = key.trim()
    setBusy(true)
    try {
      if (gateway) {
        // ① 地址先落库并设为当前：`storeApiKey` 写的是「当前服务器」的槽位，
        //    顺序反了 Key 会落到上一台（或空槽）里，建档那条请求依旧裸奔。
        const entry = store.upsertServer({ name: label.trim(), base: address.trim() })
        // ② 同一个 tick 内写 Key，见文件头的顺序说明。
        storeApiKey(trimmedKey)
        if (readApiKey() !== trimmedKey) {
          // 没写进去（localStorage 拒绝写入）：留着这条地址只会变成一台「没凭据」的死地址，
          // 下一次会话刷新必然 401。回滚掉，让用户知道本机存储不可用。
          store.deleteServer(entry.id)
          throw new ApiError(t('无法在本机保存 Key，已撤销刚添加的服务器'), 0)
        }
      }

      // ③ 服务端建档。Key 在手，这条请求才带得上凭据。
      let created: Awaited<ReturnType<typeof createProfile>>
      try {
        created = await createProfile({
          kind,
          label: label.trim(),
          ...(gateway
            ? { gatewayUrl: address.trim(), gatewayKey: trimmedKey }
            : { gatewayUrl: '', gatewayKey: '' }),
        })
      } catch (error) {
        // Key 已经落盘：不回滚、不清凭据，用户重试时不用再粘贴一遍。
        failWith(gateway ? keepKeyFailure(error) : classifyFailure(error), error)
        return
      }
      const profile = created?.profile
      if (!profile?.id) {
        failWith({ text: t('网关没有返回新建的档案'), canLogin: false }, null)
        return
      }

      if (mode === 'later') {
        // 不激活：档案先落库，主界面的提示条负责把用户领回来。
        await store.refreshProfiles()
        store.closeProfileWizard()
        store.toast(t('已创建本机档案，可随时在设置里选择接入方式'), 'info')
        setBusy(false)
        return
      }

      // ④ 服务端记录：让这条档案成为「当前档案」（generation 推进，缓存按代失效）。
      try {
        await activateProfile(profile.id)
      } catch (error) {
        failWith(gateway ? keepKeyFailure(error) : classifyFailure(error), error)
        return
      }
      // ⑤ 客户端连接：真正把请求切到这条网关地址上。网页形态会直接跳转，
      //    打包形态写入地址表后由下面的 reload 生效。
      const outcome = connectToGateway({
        label: profile.label || profile.gatewayUrl,
        gatewayUrl: profile.gatewayUrl,
      })
      draft.label = ''
      draft.address = ''
      draft.key = ''
      store.toast(t('已连接到该网关，正在重新加载'), 'success')
      setBusy(false)
      if (outcome.kind === 'switched') reload()
    } catch (error) {
      // 走到这里的是「落库 / 写 Key」阶段的失败：401 同样送登录页。
      failWith(classifyFailure(error), error)
    }
  }

  return (
    <div className='fc-app-shell'>
      <div
        className='fc-scroll-body no-dock'
        style={{ paddingTop: 'calc(var(--fc-safe-top) + 24px)' }}
      >
        <div style={{ margin: 'auto 0', width: '100%', display: 'flex', flexDirection: 'column', gap: 12 }}>
          <DashboardCard
            icon='server'
            title={canCancel ? t('添加接入方式') : t('选择接入方式')}
            subtitle={t('这台设备要用哪种方式接入？选择后可以随时在设置里切换。')}
          >
            <SegmentedControl
              inCard
              options={MODE_OPTIONS.map(item => ({ id: item.id, label: t(item.label) }))}
              value={mode}
              onChange={next => {
                setMode(next)
                setFailure(null)
              }}
            />

            {mode === 'later' ? (
              <div
                className='fc-inner-block'
                style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}
              >
                <GlyphIcon name='alert' size={16} />
                <span style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)' }}>
                  {t('先创建一份本机档案但不激活，主界面顶部会提示你回来选择接入方式。')}
                </span>
              </div>
            ) : localDisabled ? (
              <div
                className='fc-inner-block'
                style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}
              >
                <GlyphIcon name='alert' size={16} />
                <span style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)' }}>
                  {t('本机接入尚未开放：需要内嵌网关，S5 完成后可用。')}
                </span>
              </div>
            ) : (
              <>
                <input
                  type='text'
                  className='fc-input'
                  value={label}
                  onChange={e => rememberDraft({ label: e.target.value })}
                  placeholder={t('备注名（选填）')}
                />
                <input
                  type='text'
                  className='fc-input fc-mono'
                  value={address}
                  onChange={e => rememberDraft({ address: e.target.value })}
                  placeholder={t('例如 192.168.1.10:3065 或 https://gw.example.com')}
                  autoCapitalize='off'
                  autoCorrect='off'
                />
                <input
                  type='password'
                  className='fc-input fc-mono'
                  value={key}
                  onChange={e => rememberDraft({ key: e.target.value })}
                  placeholder={t('粘贴网关管理员 Key 或面板 API Key')}
                />
              </>
            )}

            {failure ? (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  fontSize: 12.5,
                  fontWeight: 600,
                  color: 'var(--fc-danger)',
                }}
              >
                <span>{failure.text}</span>
                {failure.canLogin ? (
                  <button
                    type='button'
                    className='fc-btn is-tonal is-sm is-pill'
                    disabled={busy}
                    onClick={goLogin}
                  >
                    {t('去登录')}
                  </button>
                ) : null}
              </div>
            ) : null}

            {reloadStuck ? (
              <div style={{ fontSize: 12.5, color: 'var(--fc-warning)' }}>
                {t('页面没能自动重新加载，请手动刷新。')}
              </div>
            ) : null}

            <button
              type='button'
              className='fc-btn is-primary'
              disabled={busy || localDisabled || (gateway && (!address.trim() || !key.trim()))}
              onClick={() => void handleSubmit()}
            >
              <GlyphIcon name={mode === 'later' ? 'clock' : 'check'} size={16} />
              <span>
                {localDisabled
                  ? t('本机接入尚未开放')
                  : busy
                    ? t('正在创建…')
                    : mode === 'later'
                      ? t('稍后再说')
                      : t('创建并进入')}
              </span>
            </button>

            {canCancel ? (
              <button
                type='button'
                className='fc-btn is-tonal is-pill'
                disabled={busy}
                onClick={() => store.closeProfileWizard()}
              >
                {t('取消')}
              </button>
            ) : null}
          </DashboardCard>
        </div>
      </div>
    </div>
  )
}
